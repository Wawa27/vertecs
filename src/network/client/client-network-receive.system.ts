import { System } from "../../core";
import type ClientNetworkSystem from "./ClientNetworkSystem";

/** Apply all queued revisions before presentation without coupling render and send rates. */
export default class ClientNetworkReceiveSystem extends System<[]> {
    public constructor(private readonly network: ClientNetworkSystem) {
        super([], Infinity);
    }

    protected onLoop(): void {
        this.network.processServerSnapshots();
    }
}
