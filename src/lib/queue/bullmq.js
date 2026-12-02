import { Queue, Worker } from "bullmq";
import { getBullMQConnectionOptions } from "@/lib/queue/redis";
// Common prefix for SwasthSaarthi background queues
const QUEUE_PREFIX = "swasth_saarthi";
const activeQueues = new Map();
const activeWorkers = new Map();
/**
 * Get or initialize a BullMQ Queue
 */
export function getOrCreateQueue(name, options) {
    if (activeQueues.has(name)) {
        return activeQueues.get(name);
    }
    const queue = new Queue(name, {
        connection: getBullMQConnectionOptions(),
        prefix: QUEUE_PREFIX,
        defaultJobOptions: {
            attempts: 3,
            backoff: {
                type: "exponential",
                delay: 2000,
            },
            removeOnComplete: {
                age: 3600, // keep completed jobs for 1 hour
                count: 500,
            },
            removeOnFail: {
                age: 86400, // keep failed jobs for 24 hours
            },
        },
        ...options,
    });
    activeQueues.set(name, queue);
    return queue;
}
/**
 * Create a BullMQ worker for background job execution
 */
export function createWorker(name, processor, options) {
    if (activeWorkers.has(name)) {
        return activeWorkers.get(name);
    }
    const worker = new Worker(name, processor, {
        connection: getBullMQConnectionOptions(),
        prefix: QUEUE_PREFIX,
        concurrency: 5,
        ...options,
    });
    worker.on("completed", (job) => {
        console.log(`[BullMQ] Job ${job.id} on ${name} completed`);
    });
    worker.on("failed", (job, err) => {
        console.error(`[BullMQ] Job ${job?.id} on ${name} failed:`, err.message);
    });
    activeWorkers.set(name, worker);
    return worker;
}
/**
 * Gracefully close all queues and workers
 */
export async function closeQueueConnections() {
    const closeWorkers = Array.from(activeWorkers.values()).map((w) => w.close());
    const closeQueues = Array.from(activeQueues.values()).map((q) => q.close());
    await Promise.all([...closeWorkers, ...closeQueues]);
    activeWorkers.clear();
    activeQueues.clear();
}
