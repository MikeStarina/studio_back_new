type Contacts = { name?: string; phone?: string; telegram?: string };

/**
 * Orders the team and the autotests place to check the site. They use fixed contacts:
 * the name has the separate word «Тест», the Telegram is @pinhead_test, the phone is +7 900/999 123-45-67.
 */
export const isTestOrder = ({ name = "", phone = "", telegram = "" }: Contacts): boolean =>
  /(^|[^a-zа-яё])(тест|test)([^a-zа-яё]|$)/i.test(name) ||
  // Older orders keep the Telegram inside the name: «Имя · @ник».
  /(^|\s)@?pinhead_test(\s|$)/i.test(`${name} ${telegram}`) ||
  /^[78]9(00|99)1234567$/.test(phone.replace(/\D/g, ""));
