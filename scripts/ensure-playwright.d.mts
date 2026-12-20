export declare const projectRoot: string;
export declare const playwrightCli: string;
export declare function playwrightEnvironment(): NodeJS.ProcessEnv;
export declare function ensurePlaywright(options?: { install?: boolean }): Promise<NodeJS.ProcessEnv>;
