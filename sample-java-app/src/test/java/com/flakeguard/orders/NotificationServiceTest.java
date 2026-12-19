package com.flakeguard.orders;

import java.time.Instant;
import java.util.ArrayDeque;
import java.util.UUID;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class NotificationServiceTest {
    @Test
    void deliversWhenTheQueuedTaskRuns() {
        var tasks = new ArrayDeque<Runnable>();
        var notifications = new NotificationService(tasks::add);
        var order = new Order(UUID.randomUUID(), "TEA", 1, 450, Instant.EPOCH);

        var delivery = notifications.sendConfirmation(order);
        assertFalse(delivery.isDone());
        assertFalse(notifications.wasDelivered(order.id()));
        tasks.remove().run();
        assertTrue(delivery.isDone());
        assertTrue(notifications.wasDelivered(order.id()));
    }
}
