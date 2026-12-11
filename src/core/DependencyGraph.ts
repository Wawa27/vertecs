import System from "./System";

type SystemType = System["dependencies"][number];

export default class DependencyGraph {
    public static getOrderedSystems(systems: System[]): System[] {
        // Take one eligibility snapshot before walking dependencies.
        const due = systems.filter((system) => system.hasEnoughTimePassed());
        const targets = new Map<SystemType, System | undefined>();
        const target = (type: SystemType) => {
            if (!targets.has(type)) {
                targets.set(
                    type,
                    due.find((system) => system instanceof type)
                );
            }
            return targets.get(type);
        };

        const resolving = new Set<System>();
        const resolved = new Map<System, boolean>();
        const ordered: System[] = [];
        const resolve = (system: System): boolean => {
            const previous = resolved.get(system);
            if (previous !== undefined) return previous;
            if (resolving.has(system)) {
                throw new Error(
                    `Cyclic system dependency: ${system.constructor.name}`
                );
            }
            resolving.add(system);
            const canRun = system.dependencies.every((type) => {
                const dependency = target(type);
                return dependency !== undefined && resolve(dependency);
            });
            if (canRun) {
                system.runAfter.forEach((type) => {
                    const dependency = target(type);
                    if (dependency) resolve(dependency);
                });
                ordered.push(system);
            }
            resolving.delete(system);
            resolved.set(system, canRun);
            return canRun;
        };

        due.forEach(resolve);
        return ordered;
    }
}
