import winston from 'winston';
import expressWinston from 'express-winston';
import { Request } from 'express';
import { AuthRequest } from './auth';

// Reading admin orders carries a customer's name or phone in the search query, so it is not logged.
// Actions (test flag, erasing a customer's data) carry only the order id and are logged with the admin's id.
const isAdminOrdersRead = (req: Request) =>
  req.method === 'GET' && req.originalUrl.startsWith('/api/orders/admin');

// A session cookie or an access token in a log file would let its reader act as that user or service.
const SECRET_HEADERS = ['cookie', 'authorization'];


export const requestLogger = expressWinston.logger({
  transports: [
    new winston.transports.File({ filename: 'request.log' }),
  ],
  format: winston.format.json(),
  headerBlacklist: SECRET_HEADERS,
  ignoreRoute: isAdminOrdersRead,
  dynamicMeta: (req) => ({ userId: (req as AuthRequest).user?.id }),
});

// логер ошибок
export const errorLogger = expressWinston.errorLogger({
  transports: [
    new winston.transports.File({ filename: 'error.log' }),
  ],
  format: winston.format.json(),
  headerBlacklist: SECRET_HEADERS,
  skip: isAdminOrdersRead,
});