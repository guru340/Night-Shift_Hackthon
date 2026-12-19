package com.flakeguard.orders;

import java.time.Instant;
import java.util.UUID;

import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.junit.jupiter.api.TestMethodOrder;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

@TestInstance(TestInstance.Lifecycle.PER_CLASS)
@TestMethodOrder(MethodOrderer.MethodName.class)
class OrderDependencyFixture {
    private final OrderRepository repository = new OrderRepository();
    private final Order order = new Order(UUID.randomUUID(), "MUG", 1, 1200, Instant.EPOCH);

    @Test
    void createsOrder() {
        repository.save(order);
        assertTrue(repository.findById(order.id()).isPresent());
    }

    @Test
    void readsExistingOrder() {
        assertEquals(order, repository.findById(order.id()).orElseThrow());
    }
}
