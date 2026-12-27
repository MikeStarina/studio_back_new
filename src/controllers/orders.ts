import { NextFunction, Request, Response } from "express";
import { orderClientTemplate } from "../template/orderClientTemplate";
import Order, { IOrder } from "../models/order";
import { sendMail } from "../utils/mailer";
import { paymentRequest } from "../utils/payment";
import ServerError from "../utils/server-error-class";
import { IReceiptItems, IOrderItem } from "types/orders";
import { getPaymentConfirmation } from "./payment";
import order from "../models/order";
import { findActivePromocode, NO_PROMOCODE } from "./promocodes";
import { bitrixFetch, contactQuery } from "../utils/bitrix";
import { isTestOrder } from "../utils/test-order";
import { orderDealQuery } from "../utils/order-deal";
import { priceOrder } from "../utils/order-price";
import { copyOrdersNow } from "./orders-copy";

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
  let price: Awaited<ReturnType<typeof priceOrder>>;
  let orderNumber: string | undefined;
  try {
    if (!Array.isArray(orderData.items)) throw ServerError.error400();
    activePromocode = await findActivePromocode(orderData.order_promocode?.name);
    price = await priceOrder(orderData, activePromocode);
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
    total_price: price.total,
    discounted_price: price.discounted,
    promocode: activePromocode ? activePromocode.toObject() : NO_PROMOCODE,
    order_key: orderData.order_key,
    order_details: price.items,
    isShipping: orderData.isShipping,
    shipping_city: price.point ? { ...price.point.location, code: price.point.location.city_code } : orderData.shipping_city,
    packages: orderData.packages,
    shipping_price: price.shipping,
    shipping_point: price.point ?? orderData.shipping_point,
    shipping: orderData.isShipping ? 'Доставка по РФ' : 'Самовывоз из студии',
    roistat: orderData.roistat,
    isTest: isTestOrder({ name: String(orderData.owner_name ?? ""), phone: String(orderData.owner_phone ?? "") }),
    ...(orderNumber ? { order_number: orderNumber } : {}),
  };

  let printingService = false;
  const freeShipping =
    data.promocode.mechanic === "freeShipping" ? true : false;

  try {
    let newOrder;
    newOrder = await new Order(data);

    const receiptItems: IReceiptItems[] = [];

    let allPrintPrice = 0;
    orderData.items.forEach((item: IOrderItem) => {
      if (item.printPrice > 0) {
        printingService = true;
      }
      let newReceiptItem = {
        description: printingService ? item.name + " c печатью" : item.name,
        quantity: item.qtyAll,
        amount: {
          value: (item.item_price - item.printPrice) / item.qtyAll,
          currency: "RUB",
        },
        vat_code: "2",
        payment_mode: "full_prepayment",
        payment_subject: "commodity",
      };

      allPrintPrice += item.printPrice;
      receiptItems.push(newReceiptItem);
    });

    if (printingService) {
      receiptItems.push({
        description: "Услуги печати",
        quantity: 1,
        amount: {
          value: allPrintPrice,
          currency: "RUB",
        },
        vat_code: "2",
        payment_mode: "full_prepayment",
        payment_subject: "commodity",
      });
    }

    if (data.isShipping) {
        receiptItems.push({
          description: "Доставка СДЕК",
          quantity: 1,
          amount: {
            value: data.shipping_price ?? 0,
            currency: "RUB",
          },
          vat_code: "2",
          payment_mode: "full_prepayment",
          payment_subject: "commodity",
        });

    }
    /*
    const paymentData = {
      amount: {
        value:  newOrder.isShipping ? newOrder.discounted_price + newOrder.shipping_price : newOrder.discounted_price,
        currency: "RUB",
      },
      confirmation: {
        type: "redirect",
        return_url: process.env.FRONTEND_URL || "https://studio.pnhd.ru",
      },
      receipt: {
        customer: {
          full_name: newOrder.owner_name,
          phone: newOrder.owner_phone,
          email: newOrder.owner_email,
        },
        items: receiptItems,
      },
      description: newOrder._id.toString(),
      capture: true,
      metadata: {
        id: newOrder._id.toString(),
      },
    };
    */

    const savedOrder = await newOrder.save();
    copyOrdersNow();
    const dealCreated = await createOrderDeal(
      savedOrder,
      randomManagerId,
      /^@\w{3,32}$/.test(String(orderData.owner_telegram)) ? orderData.owner_telegram : "",
      orderData.utm,
      price.notes,
    );
    sendOrderMails(savedOrder, dealCreated, price.notes);

    //const paymentUrl = await paymentRequest(paymentData);
    return res.send({ paymentUrl: '', id: savedOrder._id, price: price.shown });
  } catch {
    next(ServerError.error400());
    // next(e.message);
  }
};

type TSavedOrder = IOrder & { _id: unknown };

/** The order is already saved: a Bitrix failure is logged and reported to the staff, the customer still gets an answer. */
const createOrderDeal = async (order: TSavedOrder, managerId: number, telegram: string, utm: unknown, notes: string[]): Promise<boolean> => {
  try {
    const contactId = await addContact(order);
    const dealQuery = orderDealQuery({ order, contactId, managerId, telegram, utm, notes });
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

const sendOrderMails = (order: TSavedOrder, dealCreated: boolean, notes: string[]) => {
  try {
    sendMail({
      to: order.owner_email,
      subject: 'Пинхэд Студия | Заказ создан',
      payload: 'Скоро пришлём ссылку на оплату',
      html: orderClientTemplate(order),
    }).catch((error) => console.error('order mail to client failed:', error));
    sendMail({
      to: 'studio@pnhd.ru',
      subject: `Заказ №${order._id} ожидает оплаты${dealCreated ? '' : ', проверьте сделку в Битриксе'}`,
      payload: '',
      html: orderClientTemplate(order, {
        title: 'Новый заказ с сайта',
        lead: `Заказ №${order._id} создан и ожидает оплаты.${dealCreated ? '' : ' Битрикс не подтвердил сделку: проверьте, есть\u00A0ли она, и\u00A0если нет, заведите вручную.'}${notes.length ? ` Проверьте цену до счёта. ${notes.join('. ')}.` : ''}`,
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
