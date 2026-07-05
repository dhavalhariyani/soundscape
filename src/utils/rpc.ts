/** Minimal postMessage request/response helper for talking to a Worker. */
export interface RpcRequest<T = unknown> {
  id: number;
  payload: T;
}

export interface RpcResponse<T = unknown> {
  id: number;
  result?: T;
  error?: string;
}

export function createRpcClient<Req, Res>(worker: Worker) {
  let nextId = 0;
  const pending = new Map<number, { resolve: (v: Res) => void; reject: (e: Error) => void }>();

  worker.addEventListener("message", (event: MessageEvent<RpcResponse<Res>>) => {
    const { id, result, error } = event.data;
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (error) entry.reject(new Error(error));
    else entry.resolve(result as Res);
  });

  return function call(payload: Req, transfer: Transferable[] = []): Promise<Res> {
    const id = nextId++;
    return new Promise<Res>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, payload } satisfies RpcRequest<Req>, transfer);
    });
  };
}
