/**
 * Renders every email template variant to HTML files for a visual check.
 * Products and promocodes are taken from the database, the customer and the
 * pickup point are sample data.
 *
 * Usage:
 *   DBURL=mongodb://127.0.0.1:27117 npm run preview:emails [-- <out dir>]
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import product from "../models/product";
import promocode from "../models/promocodes";
import { otpTemplate } from "../template/otpTemplate";
import { orderClientTemplate, toAbsoluteUrl } from "../template/orderClientTemplate";
import { IMailOrderdata } from "../types/orders";

dotenv.config();

type TDetails = IMailOrderdata["order_details"];

const run = async () => {
  const dbUrl = process.env.DBURL;
  if (!dbUrl) throw new Error("DBURL is not set");
  const outDir = path.resolve(process.argv[2] || "email-previews");

  mongoose.set("strictQuery", true);
  await mongoose.connect(dbUrl, { dbName: "studio" });
  const [tee, hoodie, plain] = await product
    .find({ isForPrinting: true, editor_front_view: { $nin: ["", null] } })
    .limit(3)
    .lean();
  const promo = await promocode.findOne({ mechanic: "discount" }).lean();
  await mongoose.disconnect();
  if (!tee || !hoodie || !plain || !promo) throw new Error("Not enough products or promocodes in the database");

  const sizes = (names: string[], counts: number[]) =>
    names.map((name, i) => ({ name, qty: 10, userQty: counts[i] ?? 0, _id: name }));
  const asset = toAbsoluteUrl;

  const withPrints = [
    {
      ...tee,
      name: tee.name,
      isForPrinting: true,
      qty: sizes(["S", "M", "L", "XL"], [0, 2, 1, 0]),
      qtyAll: 3,
      prints: [
        { file: asset(tee.editor_front_view), name: "logo.png", format: "A4", size: "21×29,7 см", price: 600 },
        { file: asset(tee.editor_back_view || tee.editor_front_view), name: "back.png", format: "A3", size: "29,7×42 см", price: 900 },
      ],
    },
    {
      ...hoodie,
      name: hoodie.name,
      isForPrinting: true,
      qty: sizes(["M", "L"], [1, 1]),
      qtyAll: 2,
      front_print: `Файл: ${hoodie.editor_front_view}, Превью: ${hoodie.editor_front_view}; Размер: 30x40 см. Формат: A3`,
      back_print: `Файл: ${hoodie.editor_back_view}, Превью: ${hoodie.editor_back_view}; Размер: 21x30 см. Формат: A4`,
      lsleeve_print: "",
      rsleeve_print: "",
    },
  ] as unknown as TDetails;
  const withoutPrints = [
    { ...plain, name: plain.name, isForPrinting: false, qty: sizes(["S", "M", "L"], [1, 0, 2]), qtyAll: 3 },
  ] as unknown as TDetails;

  const point = {
    code: "SPB123",
    name: "SPB123, Санкт-Петербург, Коломяжский пр.",
    location: { city: "Санкт-Петербург", address: "Коломяжский пр., 15к2" },
  };
  const base = {
    owner_name: "Анна Смирнова",
    owner_phone: "+7 900 123-45-67",
    owner_email: "anna@example.com",
    shipping_city: { city: "Санкт-Петербург" },
    shipping_point: point,
    promocode: { name: "", mechanic: "", discount_ratio: 1 },
  };
  const order = (patch: object) => ({ ...base, ...patch }) as unknown as IMailOrderdata;
  const promoData = { name: promo.name, mechanic: promo.mechanic, discount_ratio: promo.discount_ratio };

  const files: Array<[string, string]> = [
    ["otp-register.html", otpTemplate("4827", "register")],
    ["otp-reset.html", otpTemplate("4827", "reset")],
    ["otp-change.html", otpTemplate("4827", "change")],
    ["order-prints-delivery.html", orderClientTemplate(order({ order_details: withPrints, isShipping: true, total_price: 13400, shipping_price: 390, discounted_price: 13400 }))],
    ["order-prints-delivery-promo.html", orderClientTemplate(order({ order_details: withPrints, isShipping: true, total_price: 13400, shipping_price: 390, discounted_price: Math.round(13400 * promoData.discount_ratio), promocode: promoData }))],
    ["order-staff-created.html", orderClientTemplate(order({ order_details: withPrints, isShipping: true, total_price: 13400, shipping_price: 390, discounted_price: Math.round(13400 * promoData.discount_ratio), promocode: promoData }), { title: "Новый заказ с сайта", lead: "Заказ №6750f0c2a1b2c3d4e5f60718 создан и ожидает оплаты." })],
    ["order-delivery-price-unknown.html", orderClientTemplate(order({ order_details: withoutPrints, isShipping: true, shipping_point: undefined, total_price: 3 * Number(plain.price), shipping_price: null, discounted_price: 3 * Number(plain.price) }))],
    ["order-plain-pickup.html", orderClientTemplate(order({ order_details: withoutPrints, isShipping: false, total_price: 3 * Number(plain.price), shipping_price: 0, discounted_price: 3 * Number(plain.price) }))],
    ["order-plain-pickup-promo.html", orderClientTemplate(order({ order_details: withoutPrints, isShipping: false, total_price: 3 * Number(plain.price), shipping_price: 0, discounted_price: Math.round(3 * Number(plain.price) * promoData.discount_ratio), promocode: promoData }))],
  ];

  await mkdir(outDir, { recursive: true });
  for (const [name, html] of files) await writeFile(path.join(outDir, name), html);
  console.log(`Written ${files.length} files to ${outDir}`);
};

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
