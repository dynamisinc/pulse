using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Pulse.WebApi.Data.Migrations
{
    /// <inheritdoc />
    public partial class Evaluation_PostTakenDownIndex : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateIndex(
                name: "IX_TelemetryEvents_PostTakenDown",
                table: "TelemetryEvents",
                column: "ExerciseId",
                filter: "[EventType] = N'post_taken_down'")
                .Annotation("SqlServer:Include", new[] { "ScenarioTime", "WallClockTime" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_TelemetryEvents_PostTakenDown",
                table: "TelemetryEvents");
        }
    }
}
