using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Pulse.WebApi.Data.Migrations
{
    /// <summary>
    /// evaluator-tools 02 (#235): the one migration of evaluator notes on the live timeline. Creates <c>EvaluatorNotes</c>
    /// (exercise-scoped and soft-deleted, behind the central filter; a Restrict foreign key to <c>Exercises</c>; the
    /// <c>Category</c> default <c>observation</c>) and its one index, <c>IX_EvaluatorNotes_Timeline</c> on
    /// <c>(ExerciseId, CreatedScenarioTime, CreatedWallClock, Id)</c> filtered on <c>[DeletedAt] IS NULL</c>, which also
    /// serves the foreign key. Additive only: one new table, no existing row or column changes, no backfill. Rollback
    /// (<c>Down</c>) drops the table and its rows.
    /// </summary>
    [System.Diagnostics.CodeAnalysis.SuppressMessage(
        "Naming", "CA1707:Identifiers should not contain underscores", Justification = "The migration name is <Feature>_<Change>, as the earlier Evaluation_ migration.")]
    public partial class Evaluation_EvaluatorNotes : Migration
    {
        private static readonly string[] TimelineIndexColumns = ["ExerciseId", "CreatedScenarioTime", "CreatedWallClock", "Id"];

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "EvaluatorNotes",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ExerciseId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    AuthorStaffUserId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Category = table.Column<string>(type: "nvarchar(16)", maxLength: 16, nullable: false, defaultValue: "observation"),
                    Body = table.Column<string>(type: "nvarchar(500)", maxLength: 500, nullable: false),
                    AnchorKind = table.Column<string>(type: "nvarchar(16)", maxLength: 16, nullable: false),
                    AnchorPostId = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    AnchorScenarioTime = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    CreatedScenarioTime = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    CreatedWallClock = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    DeletedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_EvaluatorNotes", x => x.Id);
                    table.ForeignKey(
                        name: "FK_EvaluatorNotes_Exercises_ExerciseId",
                        column: x => x.ExerciseId,
                        principalTable: "Exercises",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_EvaluatorNotes_Timeline",
                table: "EvaluatorNotes",
                columns: TimelineIndexColumns,
                filter: "[DeletedAt] IS NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "EvaluatorNotes");
        }
    }
}
