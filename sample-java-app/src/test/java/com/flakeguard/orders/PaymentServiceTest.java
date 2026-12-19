package com.flakeguard.orders;

import java.time.Instant;
import java.util.UUID;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;

class PaymentServiceTest {
    @Test
    void rejectsDuplicateChargesForTheSameOrderId() {
        var payments = new PaymentService();
        var order = new Order(UUID.randomUUID(), "TEA", 1, 450, Instant.EPOCH);

        assertDoesNotThrow(() -> payments.charge(order));
        assertThrows(IllegalStateException.class, () -> payments.charge(order));
    }
}
