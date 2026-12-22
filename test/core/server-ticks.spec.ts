import { expect } from "chai";
import EcsManager from "../../src/core/EcsManager";
import System from "../../src/core/System";

class Counter extends System {
    public count = 0;

    public constructor(tps?: number) {
        super([], tps);
    }

    protected onLoop() {
        this.count++;
    }
}

class Fast extends Counter {}

describe("server tick scheduling", () => {
    let now = 0;
    const timers = new Map<number, () => void>();
    const originals = {
        performance: globalThis.performance,
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
    };
    const advance = (ms: number) => {
        const end = now + ms;
        while (timers.size) {
            const next = Math.min(...timers.keys());
            if (next > end) break;
            now = next;
            const tick = timers.get(next)!;
            timers.delete(next);
            tick();
        }
        now = end;
    };

    beforeEach(() => {
        now = 0;
        Object.assign(globalThis, {
            performance: { now: () => now },
            setTimeout(tick: () => void, delay: number) {
                const due = now + Math.max(1, delay);
                expect(timers.size).to.equal(0);
                timers.set(due, tick);
                return due;
            },
            clearTimeout(id: number) {
                timers.delete(id);
            },
        });
    });

    afterEach(() => {
        Object.assign(globalThis, originals);
        timers.clear();
    });

    it("tracks the highest requested rate on add, change and removal", async () => {
        const ecs = new EcsManager();
        const slow = new Counter(20);
        const fast = new Fast(120);
        await ecs.addSystem(slow);
        await ecs.start();
        advance(1000);
        expect(slow.count).to.equal(20);
        expect([...timers.keys()]).to.deep.equal([1001]);
        await ecs.addSystem(fast);
        advance(1000);
        expect(fast.count).to.equal(120);
        fast.tps = 30;
        advance(1000);
        expect(fast.count).to.equal(150);
        ecs.removeSystem(Fast);
        advance(1000);
        expect(slow.count).to.equal(80);
        ecs.removeSystem(Counter);
        expect(timers.size).to.equal(0);
        await ecs.addSystem(slow);
        advance(100);
        expect(slow.count).to.equal(82);
        await ecs.stop();
    });

    it("anchors rate changes to the last executed tick", async () => {
        const ecs = new EcsManager();
        const slow = new Counter(1);
        class Adaptive extends Counter {
            protected onLoop() {
                slow.tps = slow.tps === 1 ? 2 : 1;
            }
        }
        await ecs.addSystem(new Adaptive(60));
        await ecs.addSystem(slow);
        await ecs.start();
        advance(500);
        expect(slow.count).to.equal(1);
        advance(50);
        expect(slow.count).to.equal(2);
        slow.sleep(1000);
        advance(999);
        expect(slow.count).to.equal(2);
        advance(50);
        expect(slow.count).to.equal(3);
        await ecs.stop();
    });

    it("keeps fractional cadences aligned with a capped dependency", async () => {
        const ecs = new EcsManager({ maxTps: 60 });
        const fast = new Fast(120);
        const medium = new Counter(40);
        medium.$dependencies = [Fast];
        const slow = new Counter(20);
        await ecs.addSystem(medium);
        await ecs.addSystem(fast);
        await ecs.addSystem(slow);
        await ecs.start();
        advance(10000);
        expect([fast.count, medium.count, slow.count]).to.deep.equal([
            600, 400, 200,
        ]);
        await ecs.stop();
    });

    it("defaults to 60 TPS and leaves no pending callbacks on stop or restart", async () => {
        const ecs = new EcsManager();
        const system = new Counter();
        expect(system.tps).to.equal(60);
        await ecs.addSystem(system);
        await ecs.start();
        await ecs.start();
        system.sleep(500);
        advance(499);
        expect(system.count).to.equal(0);
        advance(501);
        expect(system.count).to.equal(30);
        await ecs.stop();
        expect(timers.size).to.equal(0);
        await ecs.start();
        advance(1000);
        expect(system.count).to.equal(90);
        await ecs.stop();
    });

    it("keeps the browser default and follows animation frames", async () => {
        let pending = false;
        Object.assign(globalThis, {
            requestAnimationFrame: () => {
                pending = true;
                return 1;
            },
            cancelAnimationFrame: (id: number) => {
                expect(id).to.equal(1);
                pending = false;
            },
        });
        try {
            const ecs = new EcsManager();
            const system = new Counter();
            expect(system.tps).to.equal(144);
            await ecs.addSystem(system);
            await ecs.start();
            advance(1000);
            expect(system.count).to.equal(1);
            expect(pending).to.equal(true);
            await ecs.stop();
            expect(pending).to.equal(false);
        } finally {
            Reflect.deleteProperty(globalThis, "requestAnimationFrame");
            Reflect.deleteProperty(globalThis, "cancelAnimationFrame");
        }
    });

    it("rejects invalid caps", () => {
        [0, -1, Infinity, NaN].forEach((maxTps) =>
            expect(() => new EcsManager({ maxTps })).to.throw(RangeError)
        );
    });
});
