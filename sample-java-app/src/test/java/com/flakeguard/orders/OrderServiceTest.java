package com.flakeguard.orders;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.verifyNoInteractions;

@ExtendWith(MockitoExtension.class)
class OrderServiceTest {
    @Mock PaymentService payments;
    @Mock OrderRepository repository;
    @Mock NotificationService notifications;

    private final InventoryService inventory = new InventoryService();
    private final Clock clock = Clock.fixed(Instant.parse("2025-10-10T03:00:00Z"), ZoneOffset.UTC);
    private OrderService orders;

    @BeforeEach
    void setUp() {
        orders = new OrderService(inventory, payments, repository, notifications, clock);
    }

    @Test
    void chargesAndSavesBeforeSendingConfirmation() {
        Order order = orders.place("MUG", 2);

        assertEquals(clock.instant(), order.placedAt());
        assertEquals(2400, order.totalCents());
        assertEquals(8, inventory.available("MUG"));
        var flow = inOrder(payments, repository, notifications);
        flow.verify(payments).charge(order);
        flow.verify(repository).save(order);
        flow.verify(notifications).sendConfirmation(order);
    }

    @Test
    void restoresStockWhenPaymentFails() {
        doThrow(new IllegalStateException("Declined")).when(payments).charge(any(Order.class));

        assertThrows(IllegalStateException.class, () -> orders.place("MUG", 3));
        assertEquals(10, inventory.available("MUG"));
        verifyNoInteractions(repository, notifications);
    }

    @Test
    void rejectsInsufficientStockBeforeCharging() {
        assertThrows(IllegalStateException.class, () -> orders.place("MUG", 11));
        assertEquals(10, inventory.available("MUG"));
        verifyNoInteractions(payments, repository, notifications);
    }
}
