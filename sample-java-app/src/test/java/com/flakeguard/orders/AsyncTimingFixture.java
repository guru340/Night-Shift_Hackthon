package com.flakeguard.orders;

import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertTrue;

class AsyncTimingFixture {
    @Test
    void confirmationArrivesAfterShortWait() throws InterruptedException {
        var order = new Order(UUID.randomUUID(), "TEA", 1, 450, Instant.EPOCH);
        try (var transport = Executors.newSingleThreadScheduledExecutor()) {
            // Model variable transport latency. Delivery always succeeds eventually.
            var notifications = new NotificationService(task ->
                    transport.schedule(task, ThreadLocalRandom.current().nextLong(10, 111), TimeUnit.MILLISECONDS));
            notifications.sendConfirmation(order);
            Thread.sleep(60); // Bug: elapsed time isn't a completion signal.
            assertTrue(notifications.wasDelivered(order.id()), "Confirmation not delivered yet");
        }
    }
}
