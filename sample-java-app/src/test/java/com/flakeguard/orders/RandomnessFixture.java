package com.flakeguard.orders;

import java.util.Random;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;

class RandomnessFixture {
    @Test
    void reservesRandomBasket() {
        var inventory = new InventoryService();
        Long seed = Long.getLong("basket.seed");
        var random = seed == null ? new Random() : new Random(seed);
        int quantity = 1 + random.nextInt(20);
        assertDoesNotThrow(() -> inventory.reserve("MUG", quantity), "Basket size: " + quantity);
    }
}
