import { Request, Response, NextFunction } from "express";
import ServerError from "../utils/server-error-class";
import lead from "../models/lead";
import { sendMail } from "../utils/mailer";
import { getCdekToken } from "../utils/cdek-token";
import fetch from "node-fetch";
import { bitrixFetch, contactQuery } from "../utils/bitrix";
import { utmDealFields } from "../utils/utm";

export const createLead = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const { name, phone, roistat, utm } = await req.body;
  const managerIds = [11750, 12254, 12044, 11746, 11892, 14544];
  const randomManagerId = managerIds[Math.floor(Math.random() * managerIds.length)];
  try {
    const newLead = new lead({ name, phone, roistat });
    const payload = `Имя: ${name}, Телефон: ${phone}`; 
    const addContactResponse = await bitrixFetch("crm.contact.add", contactQuery(name, phone));
    const addContactsResponseJson = await addContactResponse.json();

    const bitrixCreateLeadQuery = new URLSearchParams({
      "FIELDS[TITLE]": "Заявка на звонок",
      "FIELDS[NAME]": name,
      "FIELDS[CONTACT_ID]": String(addContactsResponseJson.result),
      "FIELDS[COMMENTS]": phone,
      "FIELDS[UF_CRM_1721128589]": String(roistat),
      ...Object.fromEntries(Object.entries(utmDealFields(utm)).map(([field, value]) => [`FIELDS[${field}]`, value])),
      "FIELDS[CATEGORY_ID]": "52",
      "FIELDS[ASSIGNED_BY_ID]": String(randomManagerId),
    }).toString();
    const b24res = await bitrixFetch("crm.deal.add", bitrixCreateLeadQuery)
    const response = await b24res.json()
    console.log('response from Bitrix24 (lead creation):', response);
    //UF_CRM_1721128589
    // Код тут актуален до настройки роутов на сдек
    // const cache = await getCdekToken();
    // console.log(
    //   cache,
    //   "<< token from memory",
    //   new Date().getHours(),
    //   new Date().getMinutes()
    // );

    await newLead.save();
    // The lead is saved: a mail failure must not fail the answer or crash the process.
    sendMail({
      to: "studio@pnhd.ru",
      subject: "Новая заявка на звонок",
      payload,
      html:'',
    }).catch((error) => console.error('lead mail to staff failed:', error));
    return res.send({ message: "Заявка отправлена" });
  } catch {
    next(ServerError.error500());
  }
};


/**
 * [UF_DEPARTMENT] => Array
                        (
                            [0] => 3
                        )

                         [IS_ONLINE] => Y
 */