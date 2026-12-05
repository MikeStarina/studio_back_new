import winston from 'winston';
import expressWinston from 'express-winston';
import { Request } from 'express';

// The admin orders URL carries a customer's name or phone in the search query.
const isAdminOrders = (req: Request) => req.originalUrl.startsWith('/api/orders/admin');


export const requestLogger = expressWinston.logger({
  transports: [
    new winston.transports.File({ filename: 'request.log' }),
  ],
  format: winston.format.json(),
  // The session cookie in a log file would let its reader act as that user.
  headerBlacklist: ['cookie', 'authorization'],
  ignoreRoute: isAdminOrders,
});

// логер ошибок
export const errorLogger = expressWinston.errorLogger({
  transports: [
    new winston.transports.File({ filename: 'error.log' }),
  ],
  format: winston.format.json(),
  skip: isAdminOrders,
});