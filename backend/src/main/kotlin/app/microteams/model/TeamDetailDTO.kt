package app.microteams.model

import com.fasterxml.jackson.annotation.JsonProperty
import io.swagger.v3.oas.annotations.media.Schema
import javax.validation.Valid

/**
 * @param team
 * @param members
 */
data class TeamDetailDTO(
    @field:Valid
    @Schema(required = true, description = "")
    @param:JsonProperty("team", required = true)
    @get:JsonProperty("team", required = true)
    val team: TeamDTO,
    @field:Valid
    @Schema(required = true, description = "")
    @param:JsonProperty("members", required = true)
    @get:JsonProperty("members", required = true)
    val members: kotlin.collections.List<@Valid TeamMemberDTO>,
) {}
