package com.flakeguard.orders;

import java.time.Clock;
import java.util.Optional;
import java.util.UUID;

import org.springframework.stereotype.Service;

@Service
public class OrderService {
    private final InventoryService inventory;
    private final PaymentService payments;
    private final OrderRepository orders;
    private final NotificationService notifications;
    private final Clock clock;

    public OrderService(InventoryService inventory, PaymentService payments, OrderRepository orders,
                        NotificationService notifications, Clock clock) {
        this.inventory = inventory;
        this.payments = payments;
        this.orders = orders;
        this.notifications = notifications;
        this.clock = clock;
    }

    public Order place(String sku, int quantity) {
        int totalCents = inventory.reserve(sku, quantity);
        Order order = new Order(UUID.randomUUID(), sku, quantity, totalCents, clock.instant());
        try {
            payments.charge(order);
        } catch (RuntimeException failure) {
            inventory.release(sku, quantity);
            throw failure;
        }
        orders.save(order);
        notifications.sendConfirmation(order);
        return order;
    }

    public Optional<Order> findById(UUID id) {
        return orders.findById(id);
    }
}
