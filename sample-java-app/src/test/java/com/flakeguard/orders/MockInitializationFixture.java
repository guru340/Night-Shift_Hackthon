package com.flakeguard.orders;

import java.util.UUID;

import org.junit.jupiter.api.Test;
import org.mockito.Mock;

import static org.junit.jupiter.api.Assertions.assertTrue;

class MockInitializationFixture {
    @Mock OrderRepository repository;

    @Test
    void unknownOrderIsAbsent() {
        // Missing MockitoExtension: the annotated field was never initialized.
        assertTrue(repository.findById(UUID.randomUUID()).isEmpty());
    }
}
