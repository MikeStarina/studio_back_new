import { NextFunction, Request, Response } from "express";
import { orderClientTemplate } from "../template/orderClientTemplate";
import Order, { IOrder } from "../models/order";
import { sendMail } from "../utils/mailer";
import ServerError from "../utils/server-error-class";
import { findActivePromocode, NO_PROMOCODE } from "./promocodes";
import { bitrixFetch, contactQuery } from "../utils/bitrix";
import { isTestOrder } from "../utils/test-order";
import { orderDealQuery } from "../utils/order-deal";
import { paymentEnabled } from "./payments";

export const createOrder = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {


  const orderData = await req.body;
  const managerIds = [11750, 12254, 12044, 11746, 11892, 14544];
  const randomManagerId = managerIds[Math.floor(Math.random() * managerIds.length)];

  // The cart keeps an applied code for days: a code switched off or expired since then gives no discount.
  let activePromocode;
  let orderNumber: string | undefined;
  try {
    activePromocode = await findActivePromocode(orderData.order_promocode?.name);
    // The site server issues the number, but it comes here through the browser:
    // a malformed or already used one is dropped, and the order is saved without a number.
    const requested = typeof orderData.order_number === "string" && /^ST-\d{4,}$/.test(orderData.order_number)
      ? orderData.order_number
      : undefined;
    orderNumber = requested && !(await Order.exists({ order_number: requested })) ? requested : undefined;
  } catch (e) {
    return next(e);
  }

  const data = {
    owner_name: orderData.owner_name,
    owner_phone: orderData.owner_phone,
    owner_email: orderData.owner_email,
    total_price: orderData.order_total_price,
    discounted_price: activePromocode
      ? orderData.order_discounted_price
      : orderData.order_total_price,
    promocode: activePromocode ? activePromocode.toObject() : NO_PROMOCODE,
    order_key: orderData.order_key,
    order_details: orderData.items,
    isShipping: orderData.isShipping,
    shipping_city: orderData.shipping_city,
    packages: orderData.packages,
    shipping_price: orderData.shipping_price,
    shipping_point: orderData.shipping_point,
    shipping: orderData.isShipping ? 'Доставка по РФ' : 'Самовывоз из студии',
    roistat: orderData.roistat,
    isTest: isTestOrder({ name: String(orderData.owner_name ?? ""), phone: String(orderData.owner_phone ?? "") }),
    ...(orderNumber ? { order_number: orderNumber } : {}),
  };

  try {
    const newOrder = new Order(data);
    const savedOrder = await newOrder.save();
    const dealCreated = await createOrderDeal(
      savedOrder,
      randomManagerId,
      /^@\w{3,32}$/.test(String(orderData.owner_telegram)) ? orderData.owner_telegram : "",
      orderData.utm,
    );
    sendOrderMails(savedOrder, dealCreated);

    return res.send({ paymentUrl: '', id: savedOrder._id });
  } catch {
    next(ServerError.error400());
    // next(e.message);
  }
};

type TSavedOrder = IOrder & { _id: unknown };

/** The order is already saved: a Bitrix failure is logged and reported to the staff, the customer still gets an answer. */
const createOrderDeal = async (order: TSavedOrder, managerId: number, telegram: string, utm: unknown): Promise<boolean> => {
  try {
    const contactId = await addContact(order);
    const dealQuery = orderDealQuery({ order, contactId, managerId, telegram, utm });
    const dealResponse = await bitrixFetch("crm.deal.add", dealQuery);
    const response = await dealResponse.json();
    console.log('response from Bitrix24 (order creation):', response);
    return Boolean(response.result);
  } catch (error) {
    logBitrixFailure(`deal of order ${order._id}`, error);
    return false;
  }
};

/** The deal text has the contacts too, so the deal is created even without a linked contact. */
const addContact = async (order: TSavedOrder): Promise<unknown> => {
  try {
    const response = await bitrixFetch("crm.contact.add", contactQuery(order.owner_name, order.owner_phone));
    return (await response.json()).result;
  } catch (error) {
    logBitrixFailure(`contact of order ${order._id}`, error);
    return undefined;
  }
};

/** The message of a fetch error has the webhook address with its key: only the kind of the failure is logged. */
const logBitrixFailure = (what: string, error: unknown) => {
  const { name, type, code } = error as { name?: string; type?: string; code?: string };
  console.error(`Bitrix24 failed, ${what}:`, [name, type, code].filter(Boolean).join(" "));
};

const sendOrderMails = (order: TSavedOrder, dealCreated: boolean) => {
  try {
    sendMail({
      to: order.owner_email,
      subject: 'Пинхэд Студия | Заказ создан',
      // With payment on, the site sends the client to the bank right after checkout; the /pay link does not exist yet when this mail goes.
      payload: paymentEnabled()
        ? 'Заказ создан, осталось оплатить. Оплата через СБП открывается сразу после оформления. Если не получилось, пришлём ссылку на оплату.'
        : 'Скоро пришлём ссылку на оплату',
      html: orderClientTemplate(order),
    }).catch((error) => console.error('order mail to client failed:', error));
    sendMail({
      to: 'studio@pnhd.ru',
      subject: `Заказ №${order._id} ожидает оплаты${dealCreated ? '' : ', проверьте сделку в Битриксе'}`,
      payload: '',
      html: orderClientTemplate(order, {
        title: 'Новый заказ с сайта',
        lead: `Заказ №${order._id} создан и ожидает оплаты.${dealCreated ? '' : ' Битрикс не подтвердил сделку: проверьте, есть\u00A0ли она, и\u00A0если нет, заведите вручную.'}`,
      }),
    }).catch((error) => console.error('order mail to staff failed:', error));
  } catch (error) {
    console.error('order mail template failed:', error);
  }
};

/*
  {
    "order_number": 1000;
    "owner_name": "test";
    "owner_phone": "test";
    "owner_email": "test";
    "total_price": 10000;
  }




*/
