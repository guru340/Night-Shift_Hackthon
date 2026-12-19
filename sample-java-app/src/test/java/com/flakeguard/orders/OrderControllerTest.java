package com.flakeguard.orders;

import java.util.UUID;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
class OrderControllerTest {
    @Autowired MockMvc mvc;

    @Test
    void returnsCreatedOrderFromItsLocation() throws Exception {
        var response = mvc.perform(post("/orders").contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"sku":"TEA","quantity":2}
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.totalCents").value(900))
                .andReturn().getResponse();

        mvc.perform(get(response.getHeader("Location")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.sku").value("TEA"))
                .andExpect(jsonPath("$.quantity").value(2));
    }

    @Test
    void reportsUnknownOrders() throws Exception {
        mvc.perform(get("/orders/{id}", UUID.randomUUID())).andExpect(status().isNotFound());
    }

    @Test
    void rejectsInvalidQuantity() throws Exception {
        mvc.perform(post("/orders").contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"sku":"MUG","quantity":0}
                                """))
                .andExpect(status().isBadRequest());
    }

    @Test
    void reportsStockConflicts() throws Exception {
        mvc.perform(post("/orders").contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"sku":"MUG","quantity":11}
                                """))
                .andExpect(status().isConflict());
    }
}
