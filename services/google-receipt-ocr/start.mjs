import { createReceiptServer } from './server.mjs';
createReceiptServer().listen(Number(process.env.PORT || 8080), '0.0.0.0');
