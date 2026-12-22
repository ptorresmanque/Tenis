-- T430 (SPEC-consentimiento-y-carga.md § Modelo de datos): borrar una cuenta se llevaba también lo
-- que aceptó al reservar o inscribirse en un torneo, que respalda algo que sigue en la base. Ahora
-- esas filas quedan, sin nombre. Va aparte porque la migración anterior ya está aplicada en las
-- bases de desarrollo. No toca datos: solo cambia la clave foránea.
-- DropForeignKey
ALTER TABLE `consentimiento` DROP FOREIGN KEY `consentimiento_usuario_id_fkey`;

-- AddForeignKey
ALTER TABLE `consentimiento` ADD CONSTRAINT `consentimiento_usuario_id_fkey` FOREIGN KEY (`usuario_id`) REFERENCES `usuario`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
