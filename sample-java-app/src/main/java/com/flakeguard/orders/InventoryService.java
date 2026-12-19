package com.flakeguard.orders;

import java.util.HashMap;
import java.util.Map;

import org.springframework.stereotype.Service;

@Service
public class InventoryService {
    private static final Map<String, Integer> PRICES_CENTS = Map.of("MUG", 1200, "TEA", 450);
    private final Map<String, Integer> stock = new HashMap<>(Map.of("MUG", 10, "TEA", 20));

    public synchronized int reserve(String sku, int quantity) {
        if (quantity < 1 || !stock.containsKey(sku)) {
            throw new IllegalArgumentException("Expected a known SKU and a positive quantity");
        }
        int remaining = stock.get(sku) - quantity;
        if (remaining < 0) {
            throw new IllegalStateException("Insufficient stock for " + sku);
        }
        stock.put(sku, remaining);
        return PRICES_CENTS.get(sku) * quantity;
    }

    synchronized void release(String sku, int quantity) {
        stock.computeIfPresent(sku, (key, count) -> count + quantity);
    }

    public synchronized int available(String sku) {
        return stock.getOrDefault(sku, 0);
    }
}
