import dotenv from 'dotenv';
import fetch from 'node-fetch';

dotenv.config();
export const PAYMENT_AUTH = (process.env.PAYMENT_AUTH || '').toString();


/** The payment as the provider itself reports it, or null when it is unknown or the provider is not configured. */
export const fetchPayment = async (
  paymentId: string
): Promise<{ status?: string; metadata?: { id?: string } } | null> => {
  if (!PAYMENT_AUTH) return null;
  const res = await fetch(
    `https://api.yookassa.ru/v3/payments/${encodeURIComponent(paymentId)}`,
    {
      headers: {
        Authorization: "Basic " + Buffer.from(PAYMENT_AUTH).toString("base64"),
      },
    }
  );
  return res.ok ? res.json() : null;
};

export const paymentRequest = async (paymentData: any) => {
  const authData = Buffer.from(PAYMENT_AUTH).toString('base64');

  try {



    const res = await fetch('https://api.yookassa.ru/v3/payments/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Basic ' + authData,
        'Idempotence-Key': paymentData.metadata.id,
      },
      body: JSON.stringify(paymentData),
    })

    const resData: any = await res.json();
    const paymentUrl = await resData.confirmation.confirmation_url;
    //const paymentUrl = 'https://ya.ru'
    return paymentUrl;

  }
  catch(e) {

  }

}