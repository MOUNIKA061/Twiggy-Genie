import type { GenieStreamEvent } from '@twiggy/shared';
import type { Response } from 'express';

export interface GenieStreamWriter {
  send: (event: GenieStreamEvent) => void;
  close: () => void;
  isClosed: () => boolean;
}

/**
 * Configures an Express response as a proxy-safe Server-Sent Events (SSE) stream.
 * Disables buffering on Nginx / Railway reverse proxies so incremental deltas flush immediately.
 */
export function createGenieStreamWriter(res: Response): GenieStreamWriter {
  let closed = false;

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  res.on('close', () => {
    closed = true;
  });

  return {
    send(event: GenieStreamEvent): void {
      if (closed || res.writableEnded || res.destroyed) return;
      res.write(`event: ${event.type}\n`);
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    },
    close(): void {
      if (closed || res.writableEnded) return;
      closed = true;
      res.end();
    },
    isClosed(): boolean {
      return closed || res.writableEnded || res.destroyed;
    },
  };
}
