/**
 * Log subscription across sessions.
 *
 * The properties that must hold:
 *   - live log subscribers are subscribed again after an auto re-dial;
 *   - subscribeLogs() called before the data channel is open still reaches
 *     the daemon once the session is ready;
 *   - a session with no log subscriber does not ask for logs.
 *
 * Same testing approach as redial.test.ts: private surface + stubbed
 * network. The stubbed dial goes through the real `_checkSessionReady`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ReachyMini } from './reachy-mini.js';
import type { SessionSupervisor } from './session-supervisor.js';

interface FakeChannel {
    readyState: 'open';
    send: (raw: string) => void;
    close: () => void;
    /** `type` of every command sent on this channel, in order. */
    sent: string[];
}

/** Private surface the tests poke at, spelled out for the casts. */
interface LogInternals {
    _state: 'disconnected' | 'connected' | 'streaming';
    _selectedRobotId: string | null;
    _sessionResolve: (() => void) | null;
    _pc: { close: () => void } | null;
    _dc: FakeChannel | null;
    _iceConnected: boolean;
    _dcOpen: boolean;
    _token: string | null;
    _supervisor: SessionSupervisor;
    _checkSessionReady(): void;
    _sendToServer(msg: Record<string, unknown>): Promise<unknown>;
    _startSessionInternal(robotId: string): Promise<void>;
}

function fakeChannel(): FakeChannel {
    const sent: string[] = [];
    return {
        readyState: 'open',
        send: (raw) => sent.push((JSON.parse(raw) as { type: string }).type),
        close: vi.fn(),
        sent,
    };
}

function makeInstance(): { r: ReachyMini; internals: LogInternals } {
    const r = new ReachyMini();
    const internals = r as unknown as LogInternals;
    internals._state = 'connected';
    internals._selectedRobotId = 'robot-1';
    internals._token = 'hf_test';
    // No network in tests: endSession and friends resolve null.
    internals._sendToServer = vi.fn().mockResolvedValue(null);
    return { r, internals };
}

/** Bring a fake transport up through the real session-ready path. */
function becomeReady(internals: LogInternals, dc: FakeChannel): void {
    internals._pc = { close: vi.fn() };
    internals._dc = dc;
    internals._iceConnected = true;
    internals._dcOpen = true;
    internals._sessionResolve = () => { /* startSession caller */ };
    internals._checkSessionReady();
}

const logRequests = (dc: FakeChannel): number =>
    dc.sent.filter((type) => type === 'subscribe_logs').length;

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('log subscription across sessions', () => {
    it('subscribes live log subscribers again after a re-dial', async () => {
        const { r, internals } = makeInstance();
        const first = fakeChannel();
        const second = fakeChannel();
        becomeReady(internals, first);
        r.subscribeLogs({ onLine: () => {} });
        r.subscribeLogs({ onLine: () => {} });
        expect(logRequests(first)).toBe(1);

        internals._startSessionInternal = async () => becomeReady(internals, second);
        expect(internals._supervisor.maybeBeginRedial('test')).toBe(true);
        await vi.advanceTimersByTimeAsync(100);

        // One request per session, however many local subscribers.
        expect(logRequests(second)).toBe(1);
        await r.stopSession();
    });

    it('sends a subscription requested before the channel is open', async () => {
        const { r, internals } = makeInstance();
        r.subscribeLogs({ onLine: () => {} });

        const dc = fakeChannel();
        becomeReady(internals, dc);

        expect(logRequests(dc)).toBe(1);
        await r.stopSession();
    });

    it('does not ask for logs once every subscriber has detached', async () => {
        const { r, internals } = makeInstance();
        const detach = r.subscribeLogs({ onLine: () => {} });
        detach();

        const dc = fakeChannel();
        becomeReady(internals, dc);

        expect(logRequests(dc)).toBe(0);
        await r.stopSession();
    });
});
