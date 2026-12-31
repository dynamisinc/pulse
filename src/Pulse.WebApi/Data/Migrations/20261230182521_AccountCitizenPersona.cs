using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Pulse.WebApi.Data.Migrations
{
    /// <inheritdoc />
    public partial class AccountCitizenPersona : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "CitizenPersonaId",
                table: "Accounts",
                type: "uniqueidentifier",
                nullable: true);

            // Everyone still on the citizen persona the roster made keeps it as their own. Wrapped in EXEC so the
            // idempotent deploy script does not compile it before the column exists.
            migrationBuilder.Sql("""
                EXEC(N'
                UPDATE a
                SET a.[CitizenPersonaId] = e.[PersonaId]
                FROM [Accounts] AS a
                INNER JOIN [Enrollments] AS e ON e.[Id] = a.[EnrollmentId]
                WHERE a.[PersonaAutoCreated] = 1 AND e.[PersonaId] IS NOT NULL;
                ')
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "CitizenPersonaId",
                table: "Accounts");
        }
    }
}
