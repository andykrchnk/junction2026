export class InferenceError extends Error {
    constructor(
        message: string,
        options?: ErrorOptions,
        public readonly rejectionCode: string | null = null,
        public readonly busy = false,
    ) {
        super(message, options);
    }
}
