import { Request, Response, NextFunction } from "express";
import mongoose, { FilterQuery } from "mongoose";
import Order, { IOrder } from "../models/order";
import ServerError from "../utils/server-error-class";
import { anonymizeOrder } from "./orders-retention";
import { copyOrdersNow } from "./orders-copy";

const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE_LIMIT_DEFAULT = 20;
const PAGE_LIMIT_MAX = 100;

// The stored createdAt was the server start time for years; the creation time of _id is the real order date.
const orderDate = (id: mongoose.Types.ObjectId) => id.getTimestamp();

const idAtTime = (ms: number) => mongoose.Types.ObjectId.createFromTime(Math.floor(ms / 1000));

const mskParts = (ms: number) => {
  const d = new Date(ms + MSK_OFFSET_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth(), day: d.getUTCDate() };
};

const mskDayStart = (ms: number) => {
  const { year, month, day } = mskParts(ms);
  return Date.UTC(year, month, day) - MSK_OFFSET_MS;
};

const mskMonthBounds = (ms: number) => {
  const { year, month } = mskParts(ms);
  return {
    start: Date.UTC(year, month, 1) - MSK_OFFSET_MS,
    end: Date.UTC(year, month + 1, 1) - MSK_OFFSET_MS,
  };
};

const idRange = (startMs: number, endMs: number) => ({
  $gte: idAtTime(startMs),
  $lt: idAtTime(endMs),
});

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const queryString = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const positiveInt = (value: unknown, fallback: number) => {
  const n = Number.parseInt(queryString(value), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const parseDay = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const ms = match ? Date.UTC(+match[1], +match[2] - 1, +match[3]) : NaN;
  if (Number.isNaN(ms)) throw ServerError.error400("Дата должна быть в формате ГГГГ-ММ-ДД");
  return ms - MSK_OFFSET_MS;
};

// Phones are stored as typed, so digits may be separated by anything.
// A full Russian number is typed with 7 or 8 at will, in the search and in the order alike.
// A search with letters is a name or an order number, not a phone.
const phonePattern = (search: string) => {
  if (/\p{L}/u.test(search)) return null;
  const digits = search.replace(/\D/g, "");
  if (digits.length < 3) return null;
  const rest = /^[78]\d{10}$/.test(digits) ? digits.slice(1) : digits;
  return (rest === digits ? "" : "[78]\\D*") + rest.split("").join("\\D*");
};

const searchFilter = (search: string): FilterQuery<IOrder> => {
  const text = escapeRegex(search);
  const phone = phonePattern(search);
  return {
    $or: [
      { owner_name: { $regex: text, $options: "i" } },
      { order_key: { $regex: text, $options: "i" } },
      { order_number: { $regex: text, $options: "i" } },
      { $expr: { $regexMatch: { input: { $toString: "$_id" }, regex: text, options: "i" } } },
      ...(phone ? [{ owner_phone: { $regex: phone } }] : []),
    ],
  };
};

// The same levels the admin panel shows on a print file: below 150 dpi is low, below 200 is medium.
const DPI_LOW = 150;
const DPI_OK = 200;

const filesWithDpi = (range: Record<string, number>) => ({ print_files: { $elemMatch: { dpi: range } } });

// The order is as good as its worst print file.
const QUALITY_FILTERS: Record<string, FilterQuery<IOrder>> = {
  low: filesWithDpi({ $gt: 0, $lt: DPI_LOW }),
  medium: { $and: [filesWithDpi({ $gte: DPI_LOW, $lt: DPI_OK }), { $nor: [filesWithDpi({ $gt: 0, $lt: DPI_LOW })] }] },
  ok: { $and: [filesWithDpi({ $gte: DPI_OK }), { $nor: [filesWithDpi({ $gt: 0, $lt: DPI_OK })] }] },
};

const PRINTED: FilterQuery<IOrder> = {
  order_details: {
    $elemMatch: {
      $or: [
        { print: true },
        { printPrice: { $gt: 0 } },
        { "prints.0": { $exists: true } },
        ...["front_print", "back_print", "lsleeve_print", "rsleeve_print"].map((side) => ({ [side]: { $nin: [null, ""] } })),
      ],
    },
  },
};

const WITH_PROMOCODE: FilterQuery<IOrder> = { "promocode.name": { $nin: [null, ""] } };

// Orders stored before the source field are catalog cart ones.
const CHOICE_FILTERS: Record<string, Record<string, FilterQuery<IOrder>>> = {
  source: { constructor: { source: "constructor" }, cart: { source: { $ne: "constructor" } } },
  delivery: { delivery: { isShipping: true }, pickup: { isShipping: { $ne: true } } },
  promo: { yes: WITH_PROMOCODE, no: { $nor: [WITH_PROMOCODE] } },
  print: { yes: PRINTED, no: { $nor: [PRINTED] } },
  quality: QUALITY_FILTERS,
};

const choiceFilters = (query: Request["query"]) =>
  Object.entries(CHOICE_FILTERS).flatMap(([param, choices]) => {
    const value = queryString(query[param]);
    if (!value) return [];
    if (!Object.prototype.hasOwnProperty.call(choices, value)) throw ServerError.error400(`Некорректный фильтр: ${param}`);
    return [choices[value]];
  });

const listFilter = (query: Request["query"]): FilterQuery<IOrder> => {
  const search = queryString(query.search);
  const from = queryString(query.from);
  const to = queryString(query.to);
  const conditions: FilterQuery<IOrder>[] = [...(search ? [searchFilter(search)] : []), ...choiceFilters(query)];
  if (from || to) {
    conditions.push({
      _id: {
        ...(from ? { $gte: idAtTime(parseDay(from)) } : {}),
        ...(to ? { $lt: idAtTime(parseDay(to) + DAY_MS) } : {}),
      },
    });
  }
  if (queryString(query.hideTest) === "1") conditions.push({ isTest: { $ne: true } });
  return conditions.length > 0 ? { $and: conditions } : {};
};

// What each column of the list is sorted by; the value is computed the way the list shows it.
const SHORT_ID = { $ifNull: ["$order_number", { $toUpper: { $substrCP: [{ $toString: "$_id" }, 18, 6] } }] };
const SORT_KEYS: Record<string, unknown> = {
  date: "$_id",
  number: SHORT_ID,
  client: { $ifNull: ["$owner_name", ""] },
  total: { $ifNull: ["$discounted_price", "$total_price"] },
  promo: { $ifNull: ["$promocode.name", ""] },
  delivery: { $eq: ["$isShipping", true] },
  items: { $size: { $ifNull: ["$order_details", []] } },
};

const listSort = (query: Request["query"]) => {
  const sort = queryString(query.sort) || "date";
  const dir = queryString(query.dir) || "desc";
  if (!Object.prototype.hasOwnProperty.call(SORT_KEYS, sort) || !["asc", "desc"].includes(dir)) {
    throw ServerError.error400("Некорректная сортировка");
  }
  return { key: SORT_KEYS[sort], direction: dir === "asc" ? (1 as const) : (-1 as const) };
};

type ListedOrder = Pick<
  IOrder,
  | "owner_name"
  | "owner_phone"
  | "total_price"
  | "discounted_price"
  | "isShipping"
  | "isTest"
  | "source"
  | "order_number"
  | "anonymizedAt"
  | "imported"
> & {
  _id: mongoose.Types.ObjectId;
  promocode?: { name?: string };
  order_details?: Array<{
    print?: boolean;
    printPrice?: number;
    prints?: unknown[];
    front_print?: string;
    back_print?: string;
    lsleeve_print?: string;
    rsleeve_print?: string;
  }>;
};

const hasPrint = (details: ListedOrder["order_details"] = []) =>
  details.some(
    (d) =>
      d.print === true ||
      (d.printPrice ?? 0) > 0 ||
      (d.prints?.length ?? 0) > 0 ||
      Boolean(d.front_print || d.back_print || d.lsleeve_print || d.rsleeve_print)
  );

const toListItem = (o: ListedOrder) => ({
  _id: o._id.toHexString(),
  // Site print orders are known by their ST number, catalog ones by the tail of the id.
  shortId: o.order_number ?? o._id.toHexString().slice(-6).toUpperCase(),
  source: o.source ?? "cart",
  anonymized: Boolean(o.anonymizedAt),
  imported: Boolean(o.imported),
  createdAt: orderDate(o._id).toISOString(),
  owner_name: o.owner_name ?? "",
  owner_phone: o.owner_phone,
  total_price: o.total_price,
  discounted_price: o.discounted_price,
  promocode: o.promocode?.name ?? "",
  isShipping: Boolean(o.isShipping),
  itemsCount: o.order_details?.length ?? 0,
  hasPrint: hasPrint(o.order_details),
  isTest: Boolean(o.isTest),
});

const LIST_FIELDS = {
  owner_name: 1,
  owner_phone: 1,
  total_price: 1,
  discounted_price: 1,
  isShipping: 1,
  isTest: 1,
  source: 1,
  order_number: 1,
  anonymizedAt: 1,
  imported: 1,
  "promocode.name": 1,
  "order_details.print": 1,
  "order_details.printPrice": 1,
  "order_details.prints": 1,
  "order_details.front_print": 1,
  "order_details.back_print": 1,
  "order_details.lsleeve_print": 1,
  "order_details.rsleeve_print": 1,
};

// The name of an erased order is removed from the database; the admin panel still gets a string.
const toCard = <T extends { _id: unknown; isTest?: boolean; owner_name?: string }>(doc: T) => ({
  ...doc,
  owner_name: doc.owner_name ?? "",
  isTest: Boolean(doc.isTest),
  createdAt: orderDate(doc._id as mongoose.Types.ObjectId),
});

const toAdminError = (err: unknown) => (err instanceof ServerError ? err : ServerError.error500());

const assertOrderId = (id: string) => {
  if (!mongoose.isValidObjectId(id)) throw ServerError.error400("Некорректный номер заявки");
};

export const getOrders = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filter = listFilter(req.query);
    const limit = Math.min(positiveInt(req.query.limit, PAGE_LIMIT_DEFAULT), PAGE_LIMIT_MAX);
    const requestedPage = positiveInt(req.query.page, 1);
    const { key, direction } = listSort(req.query);
    const [total, docs] = await Promise.all([
      Order.countDocuments(filter),
      // Russian names sort by the alphabet and ST numbers by value (ST-9 before ST-10); equal values keep newest first.
      Order.aggregate<ListedOrder>([
        { $match: filter },
        { $addFields: { sortKey: key } },
        { $sort: { sortKey: direction, _id: -1 } },
        { $skip: (requestedPage - 1) * limit },
        { $limit: limit },
        { $project: LIST_FIELDS },
      ]).collation({ locale: "ru", numericOrdering: true }),
    ]);
    return res.status(200).send({
      data: docs.map(toListItem),
      total,
      page: requestedPage,
      pages: Math.ceil(total / limit),
    });
  } catch (err) {
    return next(toAdminError(err));
  }
};

export const getOrderById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    assertOrderId(req.params.id);
    const doc = await Order.findById(req.params.id).lean();
    if (!doc) throw ServerError.error404("Заявка не найдена");
    return res.status(200).send({ data: toCard(doc) });
  } catch (err) {
    return next(toAdminError(err));
  }
};

// Only the test flag is editable: the order itself is what the customer sent.
export const updateOrderFlag = async (req: Request, res: Response, next: NextFunction) => {
  try {
    assertOrderId(req.params.id);
    if (typeof req.body?.isTest !== "boolean") {
      throw ServerError.error400("Укажите isTest: true или false");
    }
    const doc = await Order.findByIdAndUpdate(
      req.params.id,
      { $set: { isTest: req.body.isTest } },
      { new: true }
    ).lean();
    if (!doc) throw ServerError.error404("Заявка не найдена");
    copyOrdersNow();
    return res.status(200).send({ data: toCard(doc) });
  } catch (err) {
    return next(toAdminError(err));
  }
};

const periodSummary = async (startMs: number, endMs: number) => {
  const [result] = await Order.aggregate<{
    totals: Array<{ count: number; sum: number }>;
    promocodes: Array<{ _id: string; count: number }>;
  }>([
    { $match: { _id: idRange(startMs, endMs), isTest: { $ne: true } } },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              // The discounted price is the site's own calculation; old orders may not have it.
              sum: { $sum: { $ifNull: ["$discounted_price", "$total_price"] } },
            },
          },
        ],
        promocodes: [
          { $match: { "promocode.name": { $nin: ["", null] } } },
          { $group: { _id: "$promocode.name", count: { $sum: 1 } } },
          { $sort: { count: -1, _id: 1 } },
        ],
      },
    },
  ]);
  return {
    count: result.totals[0]?.count ?? 0,
    sum: result.totals[0]?.sum ?? 0,
    promocodes: result.promocodes.map(({ _id, count }) => ({ name: _id, count })),
  };
};

export const getOrdersSummary = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const at = queryString(req.query.at);
    const nowMs = at ? Date.parse(at) : Date.now();
    if (Number.isNaN(nowMs)) throw ServerError.error400("Некорректная дата");
    const dayStart = mskDayStart(nowMs);
    const month = mskMonthBounds(nowMs);
    const [today, monthSummary] = await Promise.all([
      periodSummary(dayStart, dayStart + DAY_MS),
      periodSummary(month.start, month.end),
    ]);
    return res.status(200).send({ today, month: monthSummary });
  } catch (err) {
    return next(toAdminError(err));
  }
};

// Withdrawn consent: contacts are erased now, without waiting for the retention term.
export const forgetCustomer = async (req: Request, res: Response, next: NextFunction) => {
  try {
    assertOrderId(req.params.id);
    const doc = (await anonymizeOrder(req.params.id)) ?? (await Order.findById(req.params.id).lean());
    if (!doc) throw ServerError.error404("Заявка не найдена");
    copyOrdersNow();
    return res.status(200).send({ data: toCard(doc) });
  } catch (err) {
    return next(toAdminError(err));
  }
};
