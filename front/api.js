export class RequestError extends Error {
  constructor(status, data) {
    super(data?.message ?? '工单台无法处理请求');
    this.status = status;
    this.code = data?.error;
    this.details = data?.details;
  }
}

export async function json(path, options) {
  const response = await fetch(path, options);
  const type = response.headers.get('content-type');
  if (!type?.includes('application/json')) throw new Error('工单台响应中断，请使用原操作重试');
  const data = await response.json();
  if (!response.ok) throw new RequestError(response.status, data);
  return data;
}

export function mutate(operation) {
  return json('/api/actions/' + operation.action, {
    method: 'POST',
    headers: {'content-type': 'application/json', 'x-operation-id': operation.id},
    body: JSON.stringify(operation.data),
  });
}

export function atRevision(path, revision, signal) {
  return json(path + '?revision=' + encodeURIComponent(revision), {signal});
}

export function orderPath(id) {
  return '/api/orders/' + encodeURIComponent(id);
}
