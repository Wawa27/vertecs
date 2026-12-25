import type { SerializedComponent } from "../io";
import { SerializableComponent } from "../io";
import { NetworkScope } from "./is-networked.component";

/** Read-only view of a network snapshot, including nested objects and arrays. */
export type DeepReadonly<T> = {
    readonly [K in keyof T]: DeepReadonly<T[K]>;
};

/** Server-side recipients for a component, within the entity's relevance. */
export type NetworkAudience = "public" | { readonly group: string };

export type SerializedNetworkComponent<T> = SerializedComponent<T> & {
    updateTimestamp: number;
    ownerId?: string;
    scope?: NetworkScope;
};

export type PendingNetworkComponentUpdate<T> = {
    previousData: T;
    data: T;
};

/**
 * A network component is a component that is used to synchronize data over the network.
 * Components that inherit from this class will be synchronized over the network if they are attached to a networked entity.
 */
export default abstract class NetworkComponent<
    T,
> extends SerializableComponent<T> {
    protected $updateTimestamp: number;

    #lastData?: DeepReadonly<T>;

    #ownerId: string;

    #scope: NetworkScope;

    /** Server-only visibility. Serialized ownership and scope are independent. */
    #audienceGroup?: string;

    #networkUpdateRevision: number;

    // Only forced writes advance the data timestamp when the value is unchanged.
    #lastForcedUpdate = 0;

    protected constructor(ownerId?: string, scope?: NetworkScope) {
        super();
        this.$updateTimestamp = -1;
        this.#ownerId = ownerId ?? "*";
        this.#scope = scope ?? "public";
        this.#networkUpdateRevision = 0;
    }

    public serialize(
        addNetworkMetadata?: boolean
    ): SerializedNetworkComponent<T> {
        const data: SerializedNetworkComponent<T> = {
            ...super.serialize(false),
            updateTimestamp: this.$updateTimestamp,
        };
        if (addNetworkMetadata) {
            data.ownerId = this.#ownerId;
            data.scope = this.#scope;
        }
        this.#lastData = data.data;
        return data;
    }

    public deserialize(
        serializedComponent: SerializedNetworkComponent<T>
    ): void {
        this.$updateTimestamp = serializedComponent.updateTimestamp ?? -1;
        if (serializedComponent.ownerId !== undefined)
            this.ownerId = serializedComponent.ownerId;
        if (serializedComponent.scope !== undefined)
            this.scope = serializedComponent.scope;
        this.#lastData = serializedComponent.data;
        return this.read(serializedComponent.data);
    }

    /**
     * Apply an authoritative value, then replay client-side changes that the
     * server has not acknowledged yet.
     */
    public reconcile(
        serializedComponent: SerializedNetworkComponent<T>,
        pendingUpdates: PendingNetworkComponentUpdate<T>[],
        uncommittedUpdate?: PendingNetworkComponentUpdate<T>
    ): void {
        this.deserialize(serializedComponent);
        pendingUpdates.forEach(({ previousData, data }) => {
            this.replay(previousData, data);
        });

        if (pendingUpdates.length > 0) {
            this.#lastData = this.write();
        }

        if (uncommittedUpdate) {
            this.replay(uncommittedUpdate.previousData, uncommittedUpdate.data);
        }
    }

    /**
     * Server-side only. Return true if the component can be updated from the client.
     * @param data
     */
    public abstract accept(data: T): boolean;

    /**
     * Return whether this component has changed since the last snapshot.
     * Treat lastData and its nested values as immutable. Supply a new snapshot for changes.
     */
    public abstract isDirty(lastData: DeepReadonly<T>): boolean;

    /** Force the server to send the current value, even if it is unchanged. */
    public requestNetworkUpdate(): void {
        this.#networkUpdateRevision++;
        this.#lastForcedUpdate = this.#networkUpdateRevision;
    }

    public wasUpdateRequestedSince(revision: number): boolean {
        return this.#lastForcedUpdate > revision;
    }

    /** Reapply one predicted client change after an authoritative update. */
    protected replay(_previousData: T, data: T): void {
        this.read(data);
    }

    public get audience(): NetworkAudience {
        const group = this.#audienceGroup;
        return group === undefined ? "public" : { group };
    }

    public set audience(value: NetworkAudience) {
        const group = value === "public" ? undefined : value.group;
        if (group === this.#audienceGroup) return;
        this.#audienceGroup = group;
        this.#networkUpdateRevision++;
    }

    public get audienceGroup(): string | undefined {
        return this.#audienceGroup;
    }

    public get scope(): NetworkScope {
        return this.#scope;
    }

    public set scope(value: NetworkScope) {
        if (this.#scope === value) return;
        this.#scope = value;
        this.#networkUpdateRevision++;
    }

    public get ownerId(): string {
        return this.#ownerId;
    }

    public set ownerId(value: string) {
        if (this.#ownerId === value) return;
        this.#ownerId = value;
        this.#networkUpdateRevision++;
    }

    public get lastData(): DeepReadonly<T> | undefined {
        return this.#lastData;
    }

    public get updateTimestamp(): number | undefined {
        return this.$updateTimestamp;
    }

    public set updateTimestamp(value: number | undefined) {
        this.$updateTimestamp = value ?? -1;
    }

    /**
     * Local change token for server replication. Equal revisions must imply
     * unchanged data. Return undefined to check isDirty on every tick.
     */
    public get revision(): number | undefined {
        return undefined;
    }

    /** Changes on ownership, scope, audience or an explicit update request. */
    public get networkUpdateRevision(): number {
        return this.#networkUpdateRevision;
    }
}
