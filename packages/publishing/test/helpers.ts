// Copyright (c) 2026 Raahil Kulshreshtha
//
// Shared test helpers: a recording fetch stand-in so no test touches the
// network.

import type { MediaFile, PublishInput } from '../src/index.js';

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

export type Responder = (request: RecordedRequest, index: number) => Response | Promise<Response>;

/**
 * Records every request and answers from a responder function, or from a
 * queue of responses (one per request; an extra request fails the test).
 */
export function mockFetch(responder: Responder | Response[]): {
  fetchImpl: typeof fetch;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const request: RecordedRequest = {
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: init?.body,
    };
    const index = requests.length;
    requests.push(request);
    if (Array.isArray(responder)) {
      const response = responder[index];
      if (!response) {
        throw new Error(`Unexpected request #${index + 1}: ${request.method} ${request.url}`);
      }
      return response;
    }
    return responder(request, index);
  };
  return { fetchImpl, requests };
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

/** The recorded request at an index; fails loudly when it was never made. */
export function requestAt(requests: RecordedRequest[], index: number): RecordedRequest {
  const request = requests[index];
  if (!request) throw new Error(`Request #${index + 1} was never made (${requests.length} recorded).`);
  return request;
}

export function jsonBody(request: RecordedRequest): any {
  return JSON.parse(String(request.body));
}

export function formBody(request: RecordedRequest): URLSearchParams {
  return new URLSearchParams(String(request.body));
}

export function mediaFile(filename: string, contentType: string, text: string): MediaFile {
  return { data: new TextEncoder().encode(text), contentType, filename };
}

export const baseInput: PublishInput = {
  contentId: 'content-1',
  personaSlug: 'professor-steve',
  campaignSlug: 'guidedgenius',
  contentType: 'TEXT_POST',
  bodyText: 'Learning should talk back.',
  hashtags: ['#edtech'],
  cta: 'Try it.',
};

/** Runs an async action that must reject, and returns what it rejected with. */
export async function rejection(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the action to reject, but it resolved.');
}
