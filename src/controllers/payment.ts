import { NextFunction, Request, Response } from "express"
import { orderClientTemplate } from "../template/orderClientTemplate";
import order from "../models/order";
import product from "../models/product";
import { sendMail } from "../utils/mailer";
import ServerError from "../utils/server-error-class";
import { editResiduals } from "../utils/edit-resuduals";
import { fetchPayment } from "../utils/payment";
import { bitrixFetch } from "../utils/bitrix";

export const getPaymentConfirmation = async (req: Request, res: Response, next: NextFunction) => {



  const paymentId = req.body?.object?.id;
  if (typeof paymentId !== "string" || !paymentId) {
    return next(ServerError.error400());
  }

  try {
    // Anyone can send a notice: the provider is asked whether this payment exists and has succeeded.
    const payment = await fetchPayment(paymentId);
    if (payment?.status !== "succeeded" || !payment.metadata?.id) {
      return next(ServerError.error400("Платёж не подтверждён"));
    }

    const currentOrder = await order.findOne({ _id: payment.metadata.id });
    if (!currentOrder) {
      return next(ServerError.error404("Заказ не найден"));
    }
    // The provider repeats notices: a paid order is not announced twice.
    if (currentOrder.isPayed) {
      return res.status(200).send({ message: 'ok' });
    }

    currentOrder!.isPayed = true;
    currentOrder!.order_status = 'pending';

    let mailData = {
      owner_name: currentOrder!.owner_name,
      owner_phone: currentOrder!.owner_phone,
      owner_email: currentOrder!.owner_email,
      isShipping: currentOrder!.isShipping,
      shipping_city: currentOrder!.shipping_city,
      shipping_point: currentOrder!.shipping_point,
      total_price: currentOrder!.total_price,
      promocode: currentOrder!.promocode,
      discounted_price: currentOrder!.discounted_price,
      shipping_price: currentOrder!.shipping_price,
      order_details: currentOrder!.order_details,
    }

    const userMailData = {
      to: currentOrder!.owner_email,
      subject: 'Пинхэд Студия | Твой заказ оплачен',
      payload: 'Твой заказ оплачен! Немного магии, и скоро всё будет готово.',
      html: await orderClientTemplate(mailData),
    };

    let order_details_string = `Имя: ${currentOrder!.owner_name}, Телефон: ${currentOrder!.owner_phone}, Email: ${currentOrder!.owner_email}, Полная стоимость: ${currentOrder!.total_price}, ${currentOrder!.promocode ? 'Промокод ' + currentOrder!.promocode : ''}, ${currentOrder!.promocode ? 'Стоимость со скидкой ' + currentOrder!.discounted_price : ''} `;
    currentOrder!.order_details.forEach((item, index) => {
      const printList = Array.isArray(item.prints) && item.prints.length
        ? item.prints.map((print: { file?: string; size?: string; format?: string }, printIndex: number) => `Принт ${printIndex + 1}: ${print.format || ""} ${print.size || ""}, Файл: ${print.file || ""}`).join("; ")
        : `Грудь: ${item.front_print}; Спина: ${item.back_print}; Л.Рукав: ${item.lsleeve_print}; П.Рукав: ${item.rsleeve_print}`;
      order_details_string = order_details_string + `№${index + 1}: Текстиль: ${item.textile}; Количество: ${item.qtyAll}; Печать: ${printList} //`;
    })

    const staffMailData = {
      to: 'studio@pnhd.ru',
      subject: `Новый заказ ${currentOrder!._id}` ,
      payload: order_details_string,
      html: orderClientTemplate(mailData, {
        title: 'Заказ оплачен',
        lead: `Заказ №${currentOrder!._id} оплачен, можно брать в работу.`,
      }),
    };







    const addContactResponse = await bitrixFetch(`https://studio.bitrix24.ru/rest/1/3thx92texmk29ori/crm.contact.add.json?FIELDS[NAME]=${currentOrder!.owner_name}&FIELDS[PHONE][0][VALUE]=${currentOrder!.owner_phone}`);
    const addContactsResponseJson = await addContactResponse.json();

    const bitrixCreateLeadQuery = `/crm.deal.add.json?FIELDS[TITLE]=Новый заказ&FIELDS[CONTACT_ID]=${addContactsResponseJson.result}&FIELDS[COMMENTS]=${currentOrder!._id}&FIELDS[OPPORTUNITY]=${currentOrder!.isShipping ? currentOrder!.discounted_price + currentOrder!.shipping_price : currentOrder!.discounted_price}&FIELDS[UF_CRM_1712667811]=${currentOrder!.roistat}`;
    const b24res = await bitrixFetch(`https://studio.bitrix24.ru/rest/1/xc30vf9u8mxcynr9${bitrixCreateLeadQuery}`)
    const response = await b24res.json()








    await sendMail(userMailData) //письмо клиенту
    await sendMail(staffMailData) //письмо наше
    const orderDetails = currentOrder?.order_details
    await currentOrder!.save();
    //await editResiduals(orderDetails);
    return res.status(200).send({ message: 'ok' });
  }
  catch {
    return next(ServerError.error500())
  }
}