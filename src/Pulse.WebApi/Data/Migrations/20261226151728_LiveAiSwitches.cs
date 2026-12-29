using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Pulse.WebApi.Data.Migrations
{
    /// <inheritdoc />
    public partial class LiveAiSwitches : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "LiveAiEnabled",
                table: "Organizations",
                type: "bit",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "LiveAiEnabled",
                table: "Exercises",
                type: "bit",
                nullable: false,
                defaultValue: true);

            // Keep today's behaviour for a customer already running exercises: before these switches every exercise
            // could use the deployment's live provider. A new or empty organization starts off.
            // Wrapped in EXEC(N'...') - load-bearing, do not unwrap: the idempotent deploy script compiles this in
            // the same batch as the ADD above, where the new column does not exist yet (OPERATE.md).
            migrationBuilder.Sql(
                """
                EXEC(N'
                UPDATE [Organizations] SET [LiveAiEnabled] = 1
                WHERE EXISTS (SELECT 1 FROM [Exercises] WHERE [Exercises].[OrganizationId] = [Organizations].[Id]);
                ');
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "LiveAiEnabled",
                table: "Organizations");

            migrationBuilder.DropColumn(
                name: "LiveAiEnabled",
                table: "Exercises");
        }
    }
}
