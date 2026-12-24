/**
 * ERA API — Observability & SRE (Step 9)
 *
 * OpenTelemetry distributed tracing and Prometheus metrics for the API gateway.
 */

import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  trace,
  context,
  SpanStatusCode,
} from "@opentelemetry/api";
import { SemanticResourceAttributes } from "@opentelemetry/semantic-conventions";
import { Counter, Histogram, Gauge, Registry } from "prom-client";
import { type Request, type Response } from "express";

let sdk: NodeSDK | null = null;
let tracerInitialized = false;

export function initTracing(serviceName = "era-api"): void {
  if (tracerInitialized) return;
  const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!otlpEndpoint) {
    tracerInitialized = true;
    return;
  }
  try {
    sdk = new NodeSDK({
      resource: resourceFromAttributes({
        [SemanticResourceAttributes.SERVICE_NAME]: serviceName,
        [SemanticResourceAttributes.SERVICE_VERSION]: process.env.ERA_SERVICE_VERSION ?? "1.0.0",
        [SemanticResourceAttributes.DEPLOYMENT_ENVIRONMENT]:
          process.env.NODE_ENV ?? "development",
      }),
      traceExporter: new OTLPTraceExporter({
        url: otlpEndpoint.endsWith("/") ? otlpEndpoint + "v1/traces" : otlpEndpoint + "/v1/traces",
      }),
      instrumentations: [getNodeAutoInstrumentations()],
    });
    sdk.start();
    tracerInitialized = true;
  } catch {
    tracerInitialized = true;
  }
}

export function shutdownTracing(): Promise<void> {
  if (sdk) {
    return sdk.shutdown();
  }
  return Promise.resolve();
}

export function getTracer() {
  return trace.getTracer("era-api", "1.0.0");
}

export function traceAsync<T>(
  name: string,
  fn: () => Promise<T>,
  attributes?: Record<string, string | number | boolean>
): Promise<T> {
  const tracer = getTracer();
  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      const result = await fn();
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (err) {
      span.recordException(err as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: String(err) });
      throw err;
    } finally {
      span.end();
    }
  });
}

/* ------------------------------------------------------------------ */
/* Prometheus metrics                                                 */
/* ------------------------------------------------------------------ */

const metricsRegistry = new Registry();

export const httpRequestsTotal = new Counter({
  name: "era_http_requests_total",
  help: "Total number of HTTP requests",
  labelNames: ["method", "route", "status_code"],
  registers: [metricsRegistry],
});

export const httpRequestDurationSeconds = new Histogram({
  name: "era_http_request_duration_seconds",
  help: "Duration of HTTP requests in seconds",
  labelNames: ["method", "route", "status_code"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [metricsRegistry],
});

export const dbQueryDurationSeconds = new Histogram({
  name: "era_db_query_duration_seconds",
  help: "Duration of database queries in seconds",
  labelNames: ["operation", "table"],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
  registers: [metricsRegistry],
});

export const apiErrorsTotal = new Counter({
  name: "era_api_errors_total",
  help: "Total number of API errors",
  labelNames: ["error_code", "status_code"],
  registers: [metricsRegistry],
});

export const activeConnections = new Gauge({
  name: "era_active_connections",
  help: "Number of active connections",
  registers: [metricsRegistry],
});

export function recordHttpRequest(
  method: string,
  route: string,
  statusCode: number,
  durationSeconds: number
): void {
  httpRequestsTotal.inc({ method, route, status_code: String(statusCode) });
  httpRequestDurationSeconds.observe({ method, route, status_code: String(statusCode) }, durationSeconds);
}

export function recordApiError(errorCode: string, statusCode: number): void {
  apiErrorsTotal.inc({ error_code: errorCode, status_code: String(statusCode) });
}

export function recordDbQuery(operation: string, table: string, durationSeconds: number): void {
  dbQueryDurationSeconds.observe({ operation, table }, durationSeconds);
}

export function metricsHandler(_req: Request, res: Response): void {
  res.setHeader("Content-Type", metricsRegistry.contentType);
  res.end(metricsRegistry.metrics());
}

export { metricsRegistry as register };
