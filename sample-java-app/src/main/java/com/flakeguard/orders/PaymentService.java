package com.flakeguard.orders;

import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

import org.springframework.stereotype.Service;

@Service
public class PaymentService {
    private final Map<UUID, Integer> charges = new ConcurrentHashMap<>();

    public void charge(Order order) {
        if (charges.putIfAbsent(order.id(), order.totalCents()) != null) {
            throw new IllegalStateException("Order already charged: " + order.id());
        }
    }
}
