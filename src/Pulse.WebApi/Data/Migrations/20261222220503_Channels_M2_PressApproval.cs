using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Pulse.WebApi.Data.Migrations
{
    /// <summary>
    /// press-room 06 (#742): M2, the only migration after M1 in the channels migration ledger (Q-28; FU-4). Creates
    /// <c>PressReleaseEvents</c> (the append-only release audit trail: approval requests, decisions, staff bypasses, embargo
    /// cancels; a same-exercise composite foreign key onto <c>ContentItems</c>, Restrict; unique
    /// <c>(ExerciseId, ContentItemId, Sequence)</c>) and <c>PressApprovalSettings</c> (the approval routing, at most one live row
    /// per exercise: a unique index filtered on <c>[DeletedAt] IS NULL</c>, which EF wraps in <c>EXEC(N'...')</c> in the
    /// idempotent script). Both are exercise-scoped and soft-deleted, behind the central filter. Additive only: two new
    /// tables, no existing row or column changes, no backfill. Rollback (<c>Down</c>) drops both tables and their rows.
    /// </summary>
#pragma warning disable CA1707 // The Channels_M2_ ledger token is part of the migration id (the ledger tests read it).
    public partial class Channels_M2_PressApproval : Migration
#pragma warning restore CA1707
    {
        private static readonly string[] ContentItemPrincipalColumns = ["ExerciseId", "Id"];
        private static readonly string[] TrailIndexColumns = ["ExerciseId", "ContentItemId", "Sequence"];
        private static readonly string[] KindIndexColumns = ["ExerciseId", "Kind", "WallClock"];

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "PressApprovalSettings",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ExerciseId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Enabled = table.Column<bool>(type: "bit", nullable: false),
                    DefaultApproverRole = table.Column<string>(type: "nvarchar(32)", maxLength: 32, nullable: true),
                    DefaultApproverPersonaId = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    AllowSelfApproval = table.Column<bool>(type: "bit", nullable: false),
                    OrgOverridesJson = table.Column<string>(type: "nvarchar(max)", nullable: false),
                    Version = table.Column<int>(type: "int", nullable: false),
                    CreatedWallClock = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    UpdatedWallClock = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    UpdatedByStaffUserId = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    DeletedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PressApprovalSettings", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "PressReleaseEvents",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ExerciseId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ContentItemId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ApprovalId = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    Sequence = table.Column<int>(type: "int", nullable: false),
                    Kind = table.Column<string>(type: "nvarchar(32)", maxLength: 32, nullable: false),
                    OrgPersonaId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ActingHumanId = table.Column<string>(type: "nvarchar(256)", maxLength: 256, nullable: false),
                    ActorKind = table.Column<string>(type: "nvarchar(16)", maxLength: 16, nullable: false),
                    ScenarioTime = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    WallClock = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    RequestedScenarioTime = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true),
                    RequestedWallClock = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true),
                    RequestedByHumanId = table.Column<string>(type: "nvarchar(256)", maxLength: 256, nullable: true),
                    ReleaseVersion = table.Column<int>(type: "int", nullable: false),
                    Note = table.Column<string>(type: "nvarchar(2000)", maxLength: 2000, nullable: true),
                    IntentJson = table.Column<string>(type: "nvarchar(max)", nullable: true),
                    RoutingJson = table.Column<string>(type: "nvarchar(max)", nullable: true),
                    SnapshotJson = table.Column<string>(type: "nvarchar(max)", nullable: true),
                    Fingerprint = table.Column<string>(type: "nvarchar(64)", maxLength: 64, nullable: true),
                    DeletedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PressReleaseEvents", x => x.Id);
                    table.ForeignKey(
                        name: "FK_PressReleaseEvents_ContentItems_ExerciseId_ContentItemId",
                        columns: x => new { x.ExerciseId, x.ContentItemId },
                        principalTable: "ContentItems",
                        principalColumns: ContentItemPrincipalColumns,
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_PressApprovalSettings_ExerciseId",
                table: "PressApprovalSettings",
                column: "ExerciseId",
                unique: true,
                filter: "[DeletedAt] IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_PressReleaseEvents_ExerciseId_ContentItemId_Sequence",
                table: "PressReleaseEvents",
                columns: TrailIndexColumns,
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_PressReleaseEvents_ExerciseId_Kind_WallClock",
                table: "PressReleaseEvents",
                columns: KindIndexColumns);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "PressApprovalSettings");

            migrationBuilder.DropTable(
                name: "PressReleaseEvents");
        }
    }
}
