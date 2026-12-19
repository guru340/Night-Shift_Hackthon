package com.flakeguard.orders;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.UUID;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

class TimeZoneFixture {
    @Test
    void groupsOrderByBusinessDate() {
        var order = new Order(UUID.randomUUID(), "MUG", 1, 1200, Instant.parse("2025-01-01T00:30:00Z"));
        var localDate = order.placedAt().atZone(ZoneId.systemDefault()).toLocalDate();
        assertEquals(LocalDate.of(2025, 1, 1), localDate);
    }
}
