import express from 'express';
import { getRegisteredChannelHandlers } from './handlers/index.js';

export function createChannelExtensionMiddleware() {
  const router = express.Router();
  getRegisteredChannelHandlers().forEach((handler) => {
    if (!handler || typeof handler.createMiddleware !== 'function') return;
    router.use(handler.createMiddleware());
  });
  return router;
}

