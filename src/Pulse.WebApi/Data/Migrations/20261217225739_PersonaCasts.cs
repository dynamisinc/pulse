using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Pulse.WebApi.Data.Migrations
{
    /// <summary>
    /// persona-management 02 (#54): organization casts. Creates <c>PersonaCasts</c> (organization-scoped, unique
    /// <c>IX_PersonaCasts_OrganizationId_Name</c>, case-insensitive under the model collation, archived casts included) and
    /// <c>PersonaCastMembers</c> (composite key <c>CastId</c> + <c>PersonaTemplateId</c>, an <c>Order</c>; Restrict from both
    /// the cast and the template, the house rule: neither is ever deleted). Additive only: two new tables, no existing row or column changes, no backfill.
    /// Deploy and rollback notes: <c>docs/OPERATE.md</c>.
    /// </summary>
    public partial class PersonaCasts : Migration
    {
        private static readonly string[] NameIndexColumns = ["OrganizationId", "Name"];

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "PersonaCasts",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    OrganizationId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Name = table.Column<string>(type: "nvarchar(80)", maxLength: 80, nullable: false),
                    Description = table.Column<string>(type: "nvarchar(500)", maxLength: 500, nullable: true),
                    ArchivedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    CreatedByStaffUserId = table.Column<Guid>(type: "uniqueidentifier", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PersonaCasts", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "PersonaCastMembers",
                columns: table => new
                {
                    CastId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    PersonaTemplateId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Order = table.Column<int>(type: "int", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PersonaCastMembers", x => new { x.CastId, x.PersonaTemplateId });
                    table.ForeignKey(
                        name: "FK_PersonaCastMembers_PersonaCasts_CastId",
                        column: x => x.CastId,
                        principalTable: "PersonaCasts",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_PersonaCastMembers_PersonaTemplates_PersonaTemplateId",
                        column: x => x.PersonaTemplateId,
                        principalTable: "PersonaTemplates",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_PersonaCastMembers_PersonaTemplateId",
                table: "PersonaCastMembers",
                column: "PersonaTemplateId");

            migrationBuilder.CreateIndex(
                name: "IX_PersonaCasts_OrganizationId_Name",
                table: "PersonaCasts",
                columns: NameIndexColumns,
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "PersonaCastMembers");

            migrationBuilder.DropTable(
                name: "PersonaCasts");
        }
    }
}
