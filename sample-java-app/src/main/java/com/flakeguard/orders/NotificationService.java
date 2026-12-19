package com.flakeguard.orders;

import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;

@Service
public class NotificationService {
    private final Executor executor;
    private final Set<UUID> delivered = ConcurrentHashMap.newKeySet();

    public NotificationService(@Qualifier("applicationTaskExecutor") Executor executor) {
        this.executor = executor;
    }

    public CompletableFuture<Void> sendConfirmation(Order order) {
        return CompletableFuture.runAsync(() -> delivered.add(order.id()), executor);
    }

    public boolean wasDelivered(UUID orderId) {
        return delivered.contains(orderId);
    }
}
