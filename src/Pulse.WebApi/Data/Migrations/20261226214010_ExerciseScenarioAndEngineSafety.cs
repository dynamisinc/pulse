using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Pulse.WebApi.Data.Migrations
{
    /// <inheritdoc />
    public partial class ExerciseScenarioAndEngineSafety : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "EngineSafetyStates",
                columns: table => new
                {
                    ExerciseId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Clamped = table.Column<bool>(type: "bit", nullable: false),
                    GenerationStopped = table.Column<bool>(type: "bit", nullable: false),
                    DegradedReason = table.Column<string>(type: "nvarchar(400)", maxLength: 400, nullable: true),
                    CutToFake = table.Column<bool>(type: "bit", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_EngineSafetyStates", x => x.ExerciseId);
                    table.ForeignKey(
                        name: "FK_EngineSafetyStates_Exercises_ExerciseId",
                        column: x => x.ExerciseId,
                        principalTable: "Exercises",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "ExerciseScenarios",
                columns: table => new
                {
                    ExerciseId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    StorylineId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Situation = table.Column<string>(type: "nvarchar(1500)", maxLength: 1500, nullable: false),
                    Concern = table.Column<string>(type: "nvarchar(160)", maxLength: 160, nullable: false),
                    Expectation = table.Column<string>(type: "nvarchar(400)", maxLength: 400, nullable: false),
                    Hashtag = table.Column<string>(type: "nvarchar(41)", maxLength: 41, nullable: true),
                    ResponseWindowMinutes = table.Column<int>(type: "int", nullable: false),
                    CurveName = table.Column<string>(type: "nvarchar(32)", maxLength: 32, nullable: false),
                    IsStarter = table.Column<bool>(type: "bit", nullable: false),
                    StorylineStateJson = table.Column<string>(type: "nvarchar(max)", nullable: true),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    UpdatedByStaffUserId = table.Column<Guid>(type: "uniqueidentifier", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ExerciseScenarios", x => x.ExerciseId);
                    table.ForeignKey(
                        name: "FK_ExerciseScenarios_Exercises_ExerciseId",
                        column: x => x.ExerciseId,
                        principalTable: "Exercises",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "EngineSafetyStates");

            migrationBuilder.DropTable(
                name: "ExerciseScenarios");
        }
    }
}
