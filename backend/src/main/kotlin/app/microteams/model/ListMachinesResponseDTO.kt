package app.microteams.model

import com.fasterxml.jackson.annotation.JsonProperty
import io.swagger.v3.oas.annotations.media.Schema
import javax.validation.Valid

/**
 * @param machines
 * @param page
 */
data class ListMachinesResponseDTO(
    @field:Valid
    @Schema(required = true, description = "")
    @param:JsonProperty("machines", required = true)
    @get:JsonProperty("machines", required = true)
    val machines: kotlin.collections.List<@Valid MachineDTO>,
    @field:Valid
    @Schema(required = true, description = "")
    @param:JsonProperty("page", required = true)
    @get:JsonProperty("page", required = true)
    val page: PageDTO,
) {}
