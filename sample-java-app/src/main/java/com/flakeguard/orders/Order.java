package com.flakeguard.orders;

import java.time.Instant;
import java.util.UUID;

public record Order(UUID id, String sku, int quantity, int totalCents, Instant placedAt) {
}
