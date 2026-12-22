import type { Server } from "node:http";
import type { Express, NextFunction, Request, RequestHandler, Response } from "express";

/** An error that maps to a specific HTTP status and is safe to show to the caller. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string = "error",
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/** Wraps an async handler so that rejections reach the Express error handler. */
export function route(
  handler: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res).catch(next);
  };
}

/** Final error handler: known errors keep their status, anything else is logged and hidden. */
export function errorHandler(name: string) {
  return (error: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    if (res.headersSent) return;
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.code, message: error.message });
      return;
    }
    console.error(`[${name}] unhandled error:`, error);
    res.status(500).json({ error: "internal_error", message: "internal server error" });
  };
}

/** Starts an Express app on localhost and resolves once it accepts connections. */
export function listen(app: Express, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, "127.0.0.1", () => resolve(server));
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "EADDRINUSE"
          ? new Error(`port ${port} is already in use; stop the other process or change the port`)
          : error,
      );
    });
  });
}

export function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}
