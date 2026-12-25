import { expect } from "chai";
import { EcsManager, KeyboardInputSystem } from "../../src";

class Keyboard extends KeyboardInputSystem {
    public readonly calls: string[] = [];

    public constructor() {
        super([], "");
    }

    public onKeyDown(key: string) {
        this.calls.push(`down ${key}`);
    }

    public onKeyUp(key: string) {
        this.calls.push(`up ${key}`);
    }

    public onKeyRepeat(key: string) {
        this.calls.push(`repeat ${key}`);
    }
}

describe("KeyboardInputSystem", () => {
    let target: EventTarget;
    let input: Keyboard;
    let previous: PropertyDescriptor | undefined;
    const dispatch = (type: string, key: string, repeat = false) =>
        target.dispatchEvent(Object.assign(new Event(type), { key, repeat }));
    beforeEach(async () => {
        target = new EventTarget();
        previous = Object.getOwnPropertyDescriptor(globalThis, "document");
        Object.defineProperty(globalThis, "document", {
            configurable: true,
            value: target,
        });
        input = new Keyboard();
        await new EcsManager().addSystem(input);
    });
    afterEach(async () => {
        await input.stop();
        if (previous) Object.defineProperty(globalThis, "document", previous);
        else Reflect.deleteProperty(globalThis, "document");
    });
    it("keeps a quick release and second press in order and repeats once per tick", () => {
        dispatch("keydown", "D");
        dispatch("keyup", "d");
        dispatch("keydown", "D");
        dispatch("keydown", "D", true);
        input.onLoop();
        input.onLoop();
        expect(input.calls).to.deep.equal([
            "down d",
            "up d",
            "down d",
            "repeat d",
        ]);
    });
    it("discards queued events and held keys on reset until a fresh press", () => {
        dispatch("keydown", "Z");
        input.onLoop();
        dispatch("keyup", "Z");
        dispatch("keydown", "D");
        input.resetInput();
        dispatch("keydown", "D", true);
        input.onLoop();
        expect(input.calls).to.deep.equal(["down z"]);
        dispatch("keydown", "D");
        input.onLoop();
        expect(input.calls).to.deep.equal(["down z", "down d"]);
    });
    it("ignores input while stopped and listens again after restart", async () => {
        dispatch("keydown", "Z");
        await input.stop();
        dispatch("keydown", "Shift");
        await input.start(new EcsManager());
        dispatch("keydown", "D");
        input.onLoop();
        expect(input.calls).to.deep.equal(["down d"]);
    });
});
