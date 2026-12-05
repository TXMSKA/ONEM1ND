import { answerPhone, askPhone, openPairing, phoneRequests, pollPhone } from '../engine/service/devices.mjs';

// A phone signs in only through the approved pairing (B21e): it asks while Add a phone is open, the person approves it on the
// computer beside the same code, and the phone receives its access once. Home access must be open on `home`.
export async function pairPhone(home, { peer = '10.0.0.21', userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1' } = {}) {
  if (!home.phonePairing?.until || home.now() >= home.phonePairing.until) openPairing(home);
  const asked = askPhone(home, { userAgent, peer });
  const request = phoneRequests(home).find(item => item.id === asked.id);
  await answerPhone(home, { id: asked.id, decision: 'approve', binding: request.binding });
  const access = pollPhone(home, { id: asked.id, poll: asked.poll }, peer);
  if (access.state !== 'approved' || !access.token) throw new Error(`The phone was not let in: ${access.state}`);
  return access;
}
