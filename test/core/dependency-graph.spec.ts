import { expect } from "chai";
import DependencyGraph from "../../src/core/DependencyGraph";
import System from "../../src/core/System";

class TestSystem extends System {
    public due = true;

    public constructor(private readonly onTick: () => void = () => {}) {
        super([]);
    }

    public override hasEnoughTimePassed(): boolean {
        return this.due;
    }

    protected onLoop(): void {
        this.onTick();
    }
}

class Physics extends TestSystem {}
class Render extends TestSystem {}
class Input extends TestSystem {}
class Lighting extends TestSystem {}

describe("dependency graph", () => {
    it("draws on both ticks and runs physics first only when it is due", () => {
        const events: string[] = [];
        const physics = new Physics(() => events.push("physics"));
        const render = new Render(() => events.push("draw"));
        render.$runAfter = [Physics];
        const tick = () =>
            DependencyGraph.getOrderedSystems([render, physics]).forEach(
                (system) => system.loop([], [])
            );
        physics.due = false;
        tick();
        physics.due = true;
        tick();
        expect(events).to.deep.equal(["draw", "physics", "draw"]);
    });

    it("does not hold the draw for a due optional prerequisite that is blocked by a strict dependency", () => {
        const render = new Render();
        const lighting = new Lighting();
        const physics = new Physics();
        const input = new Input();
        render.$runAfter = [Lighting];
        lighting.$dependencies = [Physics];
        physics.$dependencies = [Input];
        input.due = false;
        expect(
            DependencyGraph.getOrderedSystems([
                render,
                lighting,
                physics,
                input,
            ])
        ).to.deep.equal([render]);
        input.due = true;
        expect(
            DependencyGraph.getOrderedSystems([
                render,
                lighting,
                physics,
                input,
            ])
        ).to.deep.equal([input, physics, lighting, render]);
    });

    it("ignores a missing ordering target but still gates strict dependencies", () => {
        const render = new Render();
        render.$runAfter = [Physics];
        expect(DependencyGraph.getOrderedSystems([render])).to.deep.equal([
            render,
        ]);
        render.$dependencies = [Physics];
        expect(DependencyGraph.getOrderedSystems([render])).to.have.lengthOf(0);
    });

    it("detects a cycle involving an ordering-only edge", () => {
        const render = new Render();
        const physics = new Physics();
        render.$runAfter = [Physics];
        physics.$dependencies = [Render];
        expect(() =>
            DependencyGraph.getOrderedSystems([render, physics])
        ).to.throw("Cyclic system dependency");
    });
});
