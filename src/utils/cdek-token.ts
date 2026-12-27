import fetch from "node-fetch";
import NodeCache from "node-cache";
import dotenv from "dotenv";

dotenv.config();

const CDEK_AUTH_URL = process.env.CDEK_AUTH_URL ?? "";
const CDEK_CLIENT_ID = process.env.CDEK_CLIENT_ID ?? "";
const CDEK_CLIENT_SECRET = process.env.CDEK_CLIENT_SECRET ?? "";

const myCache = new NodeCache({ checkperiod: 1 });

export const getCdekToken = async () => {
  if (myCache.has("myKey")) {
    return myCache.get("myKey");
  } else {
    try {
      const data = await fetch(
        `${CDEK_AUTH_URL}/token?grant_type=client_credentials&client_id=${CDEK_CLIENT_ID}&client_secret=${CDEK_CLIENT_SECRET}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          timeout: 5_000,
        }
      );
      //console.log(await data.json());
      const token = await data.json();
      //console.log(token);
      // console.log("load new token:", token.access_token);
      // A refusal has no token: remembered, it would switch CDEK off for an hour.
      if (token.access_token) myCache.set("myKey", token.access_token, 3599);
      return token.access_token;
    } catch (err) {
      // The message of a fetch error has the address with the client secret: only the kind of the failure is logged.
      const { name, type, code } = err as { name?: string; type?: string; code?: string };
      console.error("CDEK token request failed:", [name, type, code].filter(Boolean).join(" "));
    }
  }
};

myCache.on("expired", async (key, value) => {
  await getCdekToken();
});
