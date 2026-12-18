/** Exact public-key eviction. The durable publication journal owns retries and withdrawal state. */

import { createHash } from 'node:crypto';
import { AwsV4Signer } from 'aws4fetch';
import { assertDeliveryPath, validateCloudDeliveryConfig, type CloudDeliveryConfig } from './cloud-delivery-config';
import { deliveryEnvelope } from './cloud-delivery-response';

/** Turn one journal ID into an opaque stable AWS CallerReference. Never forward local IDs. */
function callerReference(operationId: string): string {
  if (typeof operationId !== 'string' || !operationId.trim() || operationId.length > 1024) {
    throw new Error('[storage] Missing purge operation.');
  }
  return createHash('sha256').update('zero.storage.purge.v1:').update(operationId).digest('hex');
}

/**
 * Attempt one eviction with provider-pinned credentials. False means unconfirmed,
 * including a pending CloudFront invalidation. Retry with the same operation ID.
 * This is a provider acknowledgment, never evidence of access revocation.
 */
export async function purgeCloudUrl(
  config: CloudDeliveryConfig, path: string, operationId: string,
  send: (request: Request) => Promise<Response> = request => fetch(request),
): Promise<boolean> {
  try {
    const profile = validateCloudDeliveryConfig(config);
    if (profile.type !== 'public' || !profile.purge) return false;
    assertDeliveryPath(path);
    const ref = callerReference(operationId);
    const url = profile.baseUrl + '/' + path;
    const purge = profile.purge;
    const init = { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000) } as const;
    if (purge.type === 'cloudflare') {
      const endpoint = 'https://api.cloudflare.com/client/v4/zones/' + purge.zoneId + '/purge_cache';
      const response = await send(new Request(endpoint, {
        ...init,
        headers: { authorization: 'Bearer ' + purge.apiToken, 'content-type': 'application/json' },
        body: JSON.stringify({ files: [url] }),
      }));
      const receipt = JSON.parse(await deliveryEnvelope(response, 16_384));
      return response.status === 200 && receipt?.success === true && !!receipt?.result?.id
        && typeof receipt.result.id === 'string' && !receipt.errors?.length;
    }

    const target = new URL(url).pathname;
    const endpoint = 'https://cloudfront.amazonaws.com/2020-05-31/distribution/' + purge.distributionId + '/invalidation';
    // Both values have closed ASCII alphabets. No XML, query or wildcard syntax can enter the path.
    const body = '<InvalidationBatch xmlns="http://cloudfront.amazonaws.com/doc/2020-05-31/">'
      + '<CallerReference>' + ref + '</CallerReference>'
      + '<Paths><Items><Path>' + target + '</Path></Items><Quantity>1</Quantity></Paths></InvalidationBatch>';
    const { headers } = await new AwsV4Signer({
      accessKeyId: purge.accessKeyId, secretAccessKey: purge.secretAccessKey, sessionToken: purge.sessionToken,
      service: 'cloudfront', region: 'us-east-1', url: endpoint, method: 'POST',
      headers: { 'content-type': 'application/xml' }, body, allHeaders: true,
    }).sign();
    const response = await send(new Request(endpoint, { ...init, headers, body }));
    const xml = (await deliveryEnvelope(response, 16_384)).trim().replace(/^<\?xml[^>]*>\s*/u, '');
    return response.status === 201 && /^<Invalidation(?: [^>]*)?>/u.test(xml)
      && xml.endsWith('</Invalidation>') && !xml.includes('<!') && !xml.includes('<Error')
      && xml.includes('<CallerReference>' + ref + '</CallerReference>')
      && xml.includes('<Path>' + target + '</Path>') && xml.includes('<Quantity>1</Quantity>')
      && xml.includes('<Status>Completed</Status>') && !xml.includes('InProgress');
  } catch {
    return false;
  }
}
