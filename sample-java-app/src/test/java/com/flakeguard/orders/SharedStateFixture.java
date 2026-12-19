package com.flakeguard.orders;

import org.junit.jupiter.api.RepeatedTest;

import static org.junit.jupiter.api.Assertions.assertEquals;

class SharedStateFixture {
    private static final InventoryService inventory = new InventoryService();

    @RepeatedTest(2)
    void reservesFromFreshInventory() {
        inventory.reserve("MUG", 1);
        assertEquals(9, inventory.available("MUG"));
    }
}
