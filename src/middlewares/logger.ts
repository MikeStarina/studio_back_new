import winston from 'winston';
import expressWinston from 'express-winston';


export const requestLogger = expressWinston.logger({
  transports: [
    new winston.transports.File({ filename: 'request.log' }),
  ],
  format: winston.format.json(),
  // The session cookie in a log file would let its reader act as that user.
  headerBlacklist: ['cookie', 'authorization'],
});

// логер ошибок
export const errorLogger = expressWinston.errorLogger({
  transports: [
    new winston.transports.File({ filename: 'error.log' }),
  ],
  format: winston.format.json(),
});