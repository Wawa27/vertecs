import { Entity, System } from "../core";
import type { ComponentClass } from "../core/Component";
import Component from "../core/Component";
import IsNetworked from "./is-networked.component";

export type NetworkRow = [IsNetworked, ...(Component | undefined)[]];

/**
 * The networking system is responsible for sending and receiving entities over the network.
 * This class is used by the server and the client to provide a common interface for formatting entities.
 */
export default class NetworkSystem extends System<NetworkRow> {
    $allowedNetworkComponents: ComponentClass<Component>[];

    public constructor(
        allowedNetworkComponents: ComponentClass[],
        tps?: number
    ) {
        const optional = [...new Set(allowedNetworkComponents)].filter(
            (type) => type !== IsNetworked
        );
        super({ required: [IsNetworked], optional }, tps);
        this.$allowedNetworkComponents = [IsNetworked, ...optional];
    }

    protected onLoop(
        components: NetworkRow[],
        entities: Entity[],
        deltaTime: number
    ): void {}

    public get allowedNetworkComponents(): ComponentClass[] {
        return this.$allowedNetworkComponents;
    }
}
