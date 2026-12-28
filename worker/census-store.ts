import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env.ts';
import { handleCensusStoreRequest } from './handlers.ts';
import { newRequestId } from './http.ts';
import { migrate } from './migrations.ts';

export class CensusStore extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec('PRAGMA foreign_keys = ON');
      migrate(ctx.storage);
    });
  }

  override async fetch(request: Request): Promise<Response> {
    const requestId = request.headers.get('X-Internal-Request-Id') ?? newRequestId();
    const ipHash = request.headers.get('X-Internal-Client-IP-Hash') ?? 'none';
    return handleCensusStoreRequest(this.ctx.storage, this.env, request, requestId, ipHash);
  }
}
