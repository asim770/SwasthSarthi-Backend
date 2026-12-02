import crypto from "crypto";
/**
 * MockOtpDeliveryProvider
 *
 * In-memory provider strictly for automated tests and isolated development demonstrations.
 * Never performs real SMS or Email network dispatches.
 */
export class MockOtpDeliveryProvider {
    channel = "mock";
    name = "MockOtpDeliveryProvider";
    sentStore = [];
    failNextSend = false;
    failureError = "Simulated mock provider network failure";
    isConfigured() {
        return true;
    }
    setSimulatedFailure(fail, errorMessage) {
        this.failNextSend = fail;
        if (errorMessage) {
            this.failureError = errorMessage;
        }
    }
    async sendOtp(params) {
        if (this.failNextSend) {
            this.failNextSend = false;
            return {
                success: false,
                channel: this.channel,
                provider: this.name,
                destinationMasked: params.maskedDestination,
                error: this.failureError,
            };
        }
        const messageId = `mock-${crypto.randomUUID()}`;
        const record = {
            destination: params.destination,
            otp: params.otp,
            channel: this.channel,
            timestamp: new Date(),
            ttlSeconds: params.ttlSeconds,
            messageId,
        };
        this.sentStore.push(record);
        return {
            success: true,
            channel: this.channel,
            provider: this.name,
            destinationMasked: params.maskedDestination,
            messageId,
        };
    }
    getLastSentOtp(destination) {
        if (!destination) {
            const last = this.sentStore[this.sentStore.length - 1];
            return last?.otp;
        }
        const matching = this.sentStore
            .filter((r) => r.destination.toLowerCase() === destination.toLowerCase())
            .slice(-1)[0];
        return matching?.otp;
    }
    getSentRecords() {
        return [...this.sentStore];
    }
    clear() {
        this.sentStore = [];
        this.failNextSend = false;
    }
}
