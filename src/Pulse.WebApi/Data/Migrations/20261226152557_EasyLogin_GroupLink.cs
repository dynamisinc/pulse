using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Pulse.WebApi.Data.Migrations
{
    /// <inheritdoc />
    public partial class EasyLogin_GroupLink : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "GuestJoinKeyHash",
                table: "Accounts",
                type: "nvarchar(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "ExerciseGroupLinks",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ExerciseId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    TokenHash = table.Column<string>(type: "nvarchar(64)", maxLength: 64, nullable: false),
                    ProtectedToken = table.Column<string>(type: "nvarchar(512)", maxLength: 512, nullable: false),
                    Generation = table.Column<int>(type: "int", nullable: false),
                    IssuedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    IssuedByStaffUserId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ExpiresAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    ClosedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true),
                    MaxGuests = table.Column<int>(type: "int", nullable: false),
                    JoinedCount = table.Column<int>(type: "int", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ExerciseGroupLinks", x => x.Id);
                });

            migrationBuilder.CreateIndex(
                name: "IX_Accounts_ExerciseId_GuestJoinKeyHash",
                table: "Accounts",
                columns: new[] { "ExerciseId", "GuestJoinKeyHash" },
                unique: true,
                filter: "[GuestJoinKeyHash] IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_ExerciseGroupLinks_ExerciseId",
                table: "ExerciseGroupLinks",
                column: "ExerciseId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ExerciseGroupLinks_TokenHash",
                table: "ExerciseGroupLinks",
                column: "TokenHash",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ExerciseGroupLinks");

            migrationBuilder.DropIndex(
                name: "IX_Accounts_ExerciseId_GuestJoinKeyHash",
                table: "Accounts");

            migrationBuilder.DropColumn(
                name: "GuestJoinKeyHash",
                table: "Accounts");
        }
    }
}
