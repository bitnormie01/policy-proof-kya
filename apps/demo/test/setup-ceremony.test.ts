import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SmartAccountConfig } from 'smart-account-kit';
import { createSetupCeremonyGuard } from '../browser/setup-ceremony.js';

const native = vi.hoisted(() => ({
  register: vi.fn(() => { throw new Error('Platform registration must not be invoked'); }),
  authenticate: vi.fn(() => { throw new Error('Platform authentication must not be invoked'); }),
  cancel: vi.fn(),
}));
vi.mock('@simplewebauthn/browser', () => ({
  startRegistration: native.register,
  startAuthentication: native.authenticate,
  WebAuthnAbortService: { cancelCeremony:native.cancel },
}));

type SDK = NonNullable<SmartAccountConfig['webAuthn']>;
const credential = 'aw';
const registration: Parameters<SDK['startRegistration']>[0] = {
  optionsJSON: {
    rp:{name:'Policy-Proof KYA Testnet',id:'localhost'}, user:{id:'dQ',name:'offline',displayName:'Offline fixture'},
    challenge:'Yw', pubKeyCredParams:[{type:'public-key',alg:-7}],
    authenticatorSelection:{authenticatorAttachment:'platform',residentKey:'required',userVerification:'required'},
  },
};
function request(id = credential): Parameters<SDK['startAuthentication']>[0] {
  return {optionsJSON:{rpId:'localhost',challenge:'Yw',allowCredentials:[{type:'public-key',id}],
    userVerification:'required'}};
}
function pause() {
  let resume!: () => void;
  const waiting = new Promise<void>(resolve=>{ resume=resolve; });
  return {waiting,resume};
}

afterEach(() => {
  expect(native.register).not.toHaveBeenCalled();
  expect(native.authenticate).not.toHaveBeenCalled();
  expect(native.cancel).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});
describe('locked native setup: refusal before the genuine ceremony boundary', () => {
  it('rejects either native API without a current approved operation', async () => {
    const g = createSetupCeremonyGuard(new AbortController().signal,()=>{});
    await expect(g.webAuthn.startRegistration(registration)).rejects.toThrow('Owner ceremony unavailable');
    await expect(g.webAuthn.startAuthentication(request())).rejects.toThrow('Owner ceremony unavailable');
  });

  it('refuses a late fresh connection after cancellation during its reads', async () => {
    const halt = new AbortController(), delay = pause();
    const g = createSetupCeremonyGuard(halt.signal,()=>{});
    const stopped = g.run({kind:'connect',credential},async () => {
      await delay.waiting;
      return g.webAuthn.startAuthentication(request());
    });
    const check = expect(stopped).rejects.toThrow('Owner ceremony unavailable');
    halt.abort();
    delay.resume();
    await check;
  });

  it('rechecks eligibility after authorization reads', async () => {
    let eligible = true;
    const delay = pause();
    const g = createSetupCeremonyGuard(new AbortController().signal,()=>{
      if (!eligible) throw new Error('Lost stage or focus');
    });
    const pending = g.run({kind:'authorize',credential},async () => {
      await delay.waiting;
      return g.webAuthn.startAuthentication(request());
    });
    const check = expect(pending).rejects.toThrow('Lost stage or focus');
    eligible = false;
    delay.resume();
    await check;
  });

  it('expires a dispatch ticket while an SDK read is pending', async () => {
    const time = vi.spyOn(performance,'now').mockReturnValue(5), delay = pause();
    const g = createSetupCeremonyGuard(new AbortController().signal,()=>{});
    const pending = g.run({kind:'connect',credential},async () => {
      await delay.waiting;
      return g.webAuthn.startAuthentication(request());
    });
    const check = expect(pending).rejects.toThrow('Owner ceremony unavailable');
    time.mockReturnValue(20_005);
    delay.resume();
    await check;
  });

  it('refuses mismatched methods, credentials, RP, verification and conditional UI', async () => {
    const g = createSetupCeremonyGuard(new AbortController().signal,()=>{});
    const kind = {kind:'authorize',credential} as const;
    await expect(g.run(kind,()=>g.webAuthn.startRegistration(registration))).rejects.toThrow('Owner ceremony unavailable');
    await expect(g.run(kind,()=>g.webAuthn.startAuthentication(request('Yg')))).rejects.toThrow('Owner ceremony unavailable');
    const auth = request();
    await expect(g.run(kind,()=>g.webAuthn.startAuthentication({...auth,
      optionsJSON:{...auth.optionsJSON,rpId:'elsewhere.invalid'}}))).rejects.toThrow('Owner ceremony unavailable');
    await expect(g.run(kind,()=>g.webAuthn.startAuthentication({...auth,
      optionsJSON:{...auth.optionsJSON,userVerification:'preferred'}}))).rejects.toThrow('Owner ceremony unavailable');
    await expect(g.run(kind,()=>g.webAuthn.startAuthentication({...auth,useBrowserAutofill:true}))).rejects.toThrow('Owner ceremony unavailable');
    await expect(g.run({kind:'register'},()=>g.webAuthn.startRegistration({...registration,useAutoRegister:true})))
      .rejects.toThrow('Owner ceremony unavailable');
  });

  it('refuses overlapping owner actions or a stage result without a genuine browser ceremony', async () => {
    const g = createSetupCeremonyGuard(new AbortController().signal,()=>{}), delay = pause();
    const pending = g.run({kind:'register'},async () => { await delay.waiting; return 'no-ceremony'; });
    const check = expect(pending).rejects.toThrow('Owner ceremony unavailable');
    await expect(g.run({kind:'connect',credential},async () => undefined)).rejects.toThrow('Owner ceremony unavailable');
    delay.resume();
    await check;
  });
});
