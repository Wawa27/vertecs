import { type EcsManager, System } from "../core";
import type { ComponentClass } from "../core/Component";
import Component from "../core/Component";

export default abstract class KeyboardInputSystem extends System<[Component]> {
    #pressedKeys: Set<string> = new Set();

    readonly #events: KeyboardEvent[] = [];

    #target?: Document;

    readonly #canvasId?: string;

    protected constructor(
        filter: ComponentClass[],
        canvasId: string,
        tps?: number
    ) {
        super(filter, tps, []);
        this.#canvasId = canvasId;
    }

    async initialize(): Promise<void> {
        if (this.#canvasId) {
            const canvas = document.getElementsByTagName("canvas")[0];
            if (!canvas) {
                throw new Error(`Canvas not found with id: ${this.#canvasId}`);
            }
        }
        this.#target = document;
        this.#listen();
    }

    // EcsManager initializes once on registration but can restart the same system.
    public override async start(ecsManager: EcsManager): Promise<void> {
        await super.start(ecsManager);
        this.#listen();
    }

    public override async stop(): Promise<void> {
        this.#target?.removeEventListener("keydown", this.#enqueue);
        this.#target?.removeEventListener("keyup", this.#enqueue);
        this.resetInput();
        await super.stop();
    }

    public resetInput(): void {
        this.#pressedKeys.clear();
        this.#events.length = 0;
    }

    abstract onKeyDown(key: string): void;

    abstract onKeyRepeat(key: string): void;

    abstract onKeyUp(key: string): void;

    public onLoop(): void {
        this.#pressedKeys.forEach((key) => this.onKeyRepeat(key));

        this.#events.forEach((event) => {
            const key = event.key.toLowerCase();
            if (event.type === "keyup") {
                this.#pressedKeys.delete(key);
                this.onKeyUp(key);
            } else if (!this.#pressedKeys.has(key)) {
                this.#pressedKeys.add(key);
                this.onKeyDown(key);
            }
        });
        this.#events.length = 0;
    }

    readonly #enqueue = (event: KeyboardEvent) => {
        if (!event.repeat) this.#events.push(event);
    };

    #listen(): void {
        this.#target?.addEventListener("keydown", this.#enqueue);
        this.#target?.addEventListener("keyup", this.#enqueue);
    }
}
