import axios, { type AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { getFreshIdToken } from '../lib/firebase.ts';

interface RetriableConfig extends InternalAxiosRequestConfig {
  _retryCount?: number;
}

export interface ApiClientError extends Error {
  status?: number;
  code?: string;
  networkCode?: string;
  duplicate?: boolean;
  existingId?: number;
  existingTitle?: string;
  retryable?: boolean;
  requestId?: string;
}

const MAX_GET_RETRIES = 2;

const configuredApiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim();
const API_BASE_URL = configuredApiBase
  ? configuredApiBase.replace(/\/+$/, '')
  : '/api';

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 120000,
  responseType: 'json',
  headers: {
    Accept: 'application/json',
  },
  transitional: {
    silentJSONParsing: false,
    forcedJSONParsing: true,
    clarifyTimeoutError: true,
  },
});

apiClient.interceptors.request.use(async (config) => {
  const token = await getFreshIdToken();
  config.headers.Authorization = `Bearer ${token}`;
  return config;
});

function isJsonParseErrorMessage(message: string | undefined): boolean {
  if (!message) return false;
  return (
    message.includes("Unexpected token '<'") ||
    message.includes('is not valid JSON') ||
    message.includes('Unexpected end of JSON input')
  );
}

function isTransientGetError(error: AxiosError): boolean {
  const method = (error.config?.method ?? 'get').toLowerCase();
  if (method !== 'get') return false; // Never auto-retry mutations to prevent duplicates
  const status = error.response?.status;
  if (status === 502 || status === 503 || status === 504) return true;
  if (!error.response && (error.code === 'ERR_NETWORK' || error.code === 'ECONNABORTED')) {
    return true;
  }
  if (isJsonParseErrorMessage(error.message)) {
    return true;
  }
  return false;
}

apiClient.interceptors.response.use(
  async (response) => {
    const responseType = response.config?.responseType;
    const expectsBinaryOrText =
      responseType === 'blob' || responseType === 'arraybuffer' || responseType === 'text';

    if (!expectsBinaryOrText && response.status !== 204 && typeof response.data === 'string') {
      const cfg = response.config as RetriableConfig;
      const method = (cfg.method ?? 'get').toLowerCase();
      const attempt = cfg._retryCount ?? 0;
      if (method === 'get' && attempt < MAX_GET_RETRIES) {
        cfg._retryCount = attempt + 1;
        const delayMs = attempt === 0 ? 400 : 1000;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return apiClient.request(cfg);
      }

      const contentType = String(response.headers?.['content-type'] ?? 'unknown');
      const requestId =
        typeof response.headers?.['x-request-id'] === 'string'
          ? response.headers['x-request-id']
          : undefined;
      const wrapped = new Error(
        contentType.includes('text/html')
          ? 'Server is restarting or temporarily unavailable. Please retry in a moment.'
          : `Unexpected API response format (HTTP ${response.status}, ${contentType}).`
      ) as ApiClientError;
      wrapped.status = response.status;
      wrapped.retryable = true;
      wrapped.requestId = requestId;
      return Promise.reject(wrapped);
    }

    return response;
  },
  async (error: unknown) => {
    if (axios.isAxiosError(error) && error.config && isTransientGetError(error)) {
      const cfg = error.config as RetriableConfig;
      const attempt = cfg._retryCount ?? 0;
      if (attempt < MAX_GET_RETRIES) {
        cfg._retryCount = attempt + 1;
        const delayMs = attempt === 0 ? 400 : 1000;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return apiClient.request(cfg);
      }
    }

    if (axios.isAxiosError(error)) {
      const data = error.response?.data as
        | {
            error?: unknown;
            code?: unknown;
            duplicate?: unknown;
            existingId?: unknown;
            existingTitle?: unknown;
            retryable?: unknown;
            requestId?: unknown;
          }
        | undefined;
      const serverMessage = typeof data?.error === 'string' && data.error.length > 0 ? data.error : null;
      const requestId =
        typeof data?.requestId === 'string'
          ? data.requestId
          : typeof error.response?.headers?.['x-request-id'] === 'string'
            ? error.response.headers['x-request-id']
            : undefined;
      const status = error.response?.status;
      const rawMessage = serverMessage ?? error.message ?? 'Network error. Please try again.';
      const friendlyMessage = isJsonParseErrorMessage(rawMessage)
        ? 'Server is restarting or temporarily returned an invalid response. Please retry.'
        : status === 413 && !serverMessage
          ? 'The uploaded file exceeds the server request size limit. Try a smaller PDF or configure Cloud Storage resumable uploads.'
          : status === 401 && !serverMessage
            ? 'Your session has expired. Please sign in again and retry.'
            : !error.response && (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT')
              ? 'Request timed out while communicating with the server. Please check your connection and retry.'
              : !error.response && error.code === 'ERR_NETWORK'
                ? 'Network connection failed (check connectivity, proxy size limits, or CORS configuration).'
                : rawMessage;
      const wrapped = new Error(friendlyMessage) as ApiClientError;
      wrapped.status = status;
      wrapped.code = typeof data?.code === 'string' ? data.code : undefined;
      wrapped.networkCode = error.code;
      wrapped.duplicate = Boolean(data?.duplicate);
      wrapped.existingId = typeof data?.existingId === 'number' ? data.existingId : undefined;
      wrapped.existingTitle = typeof data?.existingTitle === 'string' ? data.existingTitle : undefined;
      wrapped.retryable = Boolean(data?.retryable) || isJsonParseErrorMessage(rawMessage);
      wrapped.requestId = requestId;
      return Promise.reject(wrapped);
    }

    const fallbackMsg = error instanceof Error ? error.message : 'Network error. Please try again.';
    return Promise.reject(
      isJsonParseErrorMessage(fallbackMsg)
        ? Object.assign(
            new Error('Server is restarting or temporarily returned an invalid response. Please retry.'),
            { retryable: true }
          )
        : error instanceof Error
          ? error
          : new Error(fallbackMsg)
    );
  }
);
